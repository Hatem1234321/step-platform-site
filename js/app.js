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
let isSigningOut = false;
let cloudSyncTimer = null;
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
    console.error('خطأ أثناء حفظ التقدم في Supabase:', error.message);
  }
}

function scheduleCloudSave(progressData) {
  const clean = sanitizeStateObject(progressData);
  persistStateLocally(clean);

  if (!sbClient || !currentUser || isSyncingFromCloud) return;

  clearTimeout(cloudSyncTimer);
  cloudSyncTimer = setTimeout(() => {
    saveProgressToCloud(clean);
  }, 150);
}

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
  if (!user || isSigningOut) return;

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
      renderUserAvatars();
      syncScreens();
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
        renderUserAvatars();
        syncScreens();
      } else {
        state = getDefaultState();
        if (user.email) {
          state.profile.name = user.email.split('@')[0];
        }
        forceAuthGateScreen = false;
        guestEnteredSetup = true;
        persistStateLocally(state);
        applyAppearance();
        renderUserAvatars();
        syncScreens();
      }
    }
  } finally {
    isSyncingFromCloud = false;
  }
}

async function syncProgressNow() {
  if (!currentUser) {
    saveState();
    renderUserAvatars();
    showToast('تم حفظ تقدمك محلياً؛ سجّل دخولك لحفظه على حسابك.');
    return;
  }
  await saveProgressToCloud(state);
  renderUserAvatars();
  showToast('تم حفظ صورة الحساب والتقدم على حسابك.');
}

async function signInWithGoogle() {
  if (!sbClient) {
    showToast('مكتبة Supabase غير متاحة حالياً.');
    return;
  }

  isSigningOut = false;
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
  if (typeof applySectionFade === 'function') {
    applySectionFade();
  }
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
        isSigningOut = false;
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
        isSigningOut = false;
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

async function signOutUser(event) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }

  isSigningOut = true;
  clearTimeout(cloudSyncTimer);

  const userToSave = currentUser;
  const snapshotState = sanitizeStateObject(state);

  if (userToSave && userToSave.id) {
    try {
      localStorage.setItem(getStorageKeyForUser(userToSave), JSON.stringify(snapshotState));
    } catch {}
  }

  forceAuthGateScreen = true;
  avatarMenuOpen = false;
  currentUser = null;
  guestEnteredSetup = false;

  const freshDefault = getDefaultState();
  freshDefault.onboarded = false;
  freshDefault.profile.name = '';
  state = freshDefault;
  memoryFallbackState = JSON.parse(JSON.stringify(freshDefault));

  try {
    localStorage.setItem(LOCAL_PROGRESS_KEY, JSON.stringify(freshDefault));
    localStorage.setItem(STORAGE_KEY, JSON.stringify(freshDefault));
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
  renderUserAvatars();
  resetScrollToTop();
  showToast('تم تسجيل الخروج بنجاح.');

  if (sbClient) {
    try {
      if (userToSave && userToSave.id) {
        await sbClient
          .from('user_progress')
          .upsert(
            {
              user_id: userToSave.id,
              data: snapshotState,
              updated_at: new Date().toISOString()
            },
            { onConflict: 'user_id' }
          );
      }
      await sbClient.auth.signOut({ scope: 'local' });
    } catch (err) {
      console.error('خطأ أثناء إنهاء الجلسة السحابية:', err);
    }
  }

  isSigningOut = false;
}
window.signOutUser = signOutUser;

function bindLogoutButtonEverywhere() {
  const logoutBtn = document.getElementById('logout-btn');
  if (!logoutBtn) return;
  logoutBtn.type = 'button';
  logoutBtn.disabled = false;
  logoutBtn.onclick = signOutUser;
  if (!logoutBtn.dataset.logoutBound) {
    logoutBtn.dataset.logoutBound = '1';
    logoutBtn.addEventListener('click', signOutUser);
  }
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
  isSigningOut = false;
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
  bindLogoutButtonEverywhere();

  const statusEl = document.getElementById('auth-status');
  const topBadgeEl = document.getElementById('topbarAccountBadge');
  const loginBtn = document.getElementById('google-login-btn');
  const logoutBtn = document.getElementById('logout-btn');

  if (user && !forceAuthGateScreen && !isSigningOut) {
    guestEnteredSetup = true;
  }

  const label = user && !isSigningOut ? (user.email || 'حساب متصل') : 'وضع الزائر (محلي)';
  if (statusEl) {
    statusEl.textContent = label;
  }
  if (topBadgeEl) {
    topBadgeEl.textContent = user && !isSigningOut ? (user.email || 'حساب متصل') : 'وضع الزائر';
  }
  if (loginBtn) {
    loginBtn.style.display = user && !isSigningOut ? 'none' : 'block';
  }
  if (logoutBtn) {
    logoutBtn.style.setProperty('display', 'inline-flex', 'important');
    logoutBtn.style.setProperty('background-color', '#dc2626', 'important');
    logoutBtn.style.setProperty('color', '#ffffff', 'important');
    logoutBtn.style.setProperty('border', '1px solid #ef4444', 'important');
  }

  if (!state.onboarded || forceAuthGateScreen) {
    setOnboardingStep(forceAuthGateScreen ? 'auth' : (user || guestEnteredSetup ? 'profile' : 'auth'));
  }
}

async function initAuthAndCloudSync() {
  bindLogoutButtonEverywhere();
  document.getElementById('google-login-btn')?.addEventListener('click', signInWithGoogle);
  document.getElementById('emailAuthForm')?.addEventListener('submit', handleEmailPasswordSubmit);
  setEmailAuthMode(authMode);

  if (!sbClient) {
    updateAuthUI(null);
    return;
  }

  const { data: { session } } = await sbClient.auth.getSession();
  currentUser = session?.user || null;
  updateAuthUI(currentUser);

  if (currentUser && !forceAuthGateScreen && !isSigningOut) {
    await applyCloudProgressToPlatform(currentUser);
  }

  sbClient.auth.onAuthStateChange(async (event, newSession) => {
    if (event === 'SIGNED_OUT' || forceAuthGateScreen || isSigningOut) {
      currentUser = null;
      updateAuthUI(null);
      if (!state.onboarded || forceAuthGateScreen) {
        setOnboardingStep('auth');
      }
      return;
    }

    currentUser = newSession?.user || null;
    updateAuthUI(currentUser);

    if (currentUser) {
      await applyCloudProgressToPlatform(currentUser);
    }
  });
}

// ================= إدارة الصورة الشخصية =================
function getUserInitial() {
  const name = (state?.profile?.name || currentUser?.email || 'م').trim();
  return name ? name.charAt(0).toUpperCase() : 'م';
}

function renderUserAvatars() {
  const avatarValue = (state?.profile?.avatar || '').trim();
  const initial = getUserInitial();

  document.querySelectorAll('[data-user-avatar-img]').forEach((img) => {
    const parentCircle = img.closest('.rounded-full, .rounded-2xl') || img.parentElement;
    if (parentCircle) {
      parentCircle.classList.remove('hidden');
      if (!parentCircle.style.width && !parentCircle.className.includes('w-')) {
        parentCircle.style.width = '64px';
        parentCircle.style.height = '64px';
      }
    }

    if (avatarValue && (avatarValue.startsWith('data:image') || avatarValue.startsWith('http'))) {
      img.src = avatarValue;
      img.classList.remove('hidden');
      img.style.display = 'block';
    } else {
      img.removeAttribute('src');
      img.classList.add('hidden');
      img.style.display = 'none';
    }
  });

  document.querySelectorAll('[data-user-avatar-fallback]').forEach((span) => {
    const parentCircle = span.closest('.rounded-full, .rounded-2xl') || span.parentElement;
    if (parentCircle) {
      parentCircle.classList.remove('hidden');
    }

    if (avatarValue && !avatarValue.startsWith('data:image') && !avatarValue.startsWith('http')) {
      span.textContent = avatarValue;
      span.classList.remove('hidden');
      span.style.display = 'inline-flex';
      span.style.alignItems = 'center';
      span.style.justifyContent = 'center';
    } else if (!avatarValue) {
      span.textContent = initial;
      span.classList.remove('hidden');
      span.style.display = 'inline-flex';
      span.style.alignItems = 'center';
      span.style.justifyContent = 'center';
    } else {
      span.classList.add('hidden');
      span.style.display = 'none';
    }
  });

  document.querySelectorAll('[data-topbar-user-name]').forEach((el) => {
    el.textContent = (state?.profile?.name || '').trim() || 'الصفحة الشخصية';
  });
}

function triggerAvatarFilePicker() {
  const input = document.getElementById('profileAvatarUpload');
  if (input) {
    input.click();
  }
}

function handleAvatarFileUpload(event) {
  const file = event?.target?.files?.[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = () => {
    state.profile.avatar = String(reader.result || '');
    avatarMenuOpen = false;
    saveState();
    renderUserAvatars();
    showToast('تم تحديث الصورة الشخصية.');
  };
  reader.readAsDataURL(file);
  event.target.value = '';
}

function pickPresetAvatar(emoji) {
  state.profile.avatar = emoji;
  avatarMenuOpen = false;
  saveState();
  renderUserAvatars();
  showToast('تم اختيار الرمز للصورة الشخصية.');
}

function resetCustomAvatar() {
  state.profile.avatar = '';
  avatarMenuOpen = false;
  saveState();
  renderUserAvatars();
  showToast('تم حذف الصورة الشخصية.');
}

window.renderUserAvatars = renderUserAvatars;
window.triggerAvatarFilePicker = triggerAvatarFilePicker;
window.handleAvatarFileUpload = handleAvatarFileUpload;
window.pickPresetAvatar = pickPresetAvatar;
window.resetCustomAvatar = resetCustomAvatar;

// ================= منطق المنصة والتخزين والاختبار وبنك الأخطاء =================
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
  } catch {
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
  } catch {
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
      h,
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
    h,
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

function applyAppearance() {
  const p = getPalette();
  const root = document.documentElement;
  root.classList.toggle('dark', p.dark);

  const themeKey = (p.dark ? 'd|' : 'l|') + p.accent;
  if (themeKey !== lastThemeKey) {
    lastThemeKey = themeKey;
    let styleEl = document.getElementById('dynamicThemeStyle');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'dynamicThemeStyle';
      document.head.appendChild(styleEl);
    }

    const cardBorder = p.dark ? hsla(p.h, 35, 55, 0.16) : hsla(p.h, 30, 45, 0.14);
    const cardShadow = p.dark ? '0 12px 32px -12px rgba(0,0,0,0.55)' : '0 10px 28px -14px rgba(15,23,42,0.12)';
    const hoverShadow = p.dark ? '0 16px 36px -12px rgba(0,0,0,0.70)' : '0 14px 32px -12px rgba(15,23,42,0.16)';

    styleEl.textContent =
      'html, body { background: ' + p.bgSolid + ' !important; background-image: ' + p.pageGlow + ' !important; background-attachment: fixed !important; color: ' + p.textSecondary + ' !important; }' +
      'h1, h2, h3, h4, .font-bold { color: ' + (p.dark ? '#f8fafc' : '#0f172a') + '; }' +
      '.surface-card { background: ' + p.cardBg + ' !important; border: 1px solid ' + cardBorder + ' !important; box-shadow: ' + cardShadow + ' !important; }' +
      '.elevated-box { background: ' + p.secBg + ' !important; color: ' + p.secText + ' !important; border: 1px solid ' + p.border + ' !important; }' +
      '.elevated-box:hover { background: ' + p.secHover + ' !important; }' +
      '.subtle-box { background: ' + p.subtleBg + ' !important; border: 1px solid ' + p.border + ' !important; }' +
      '.accent-btn { background: ' + p.priBg + ' !important; color: ' + p.onAccent + ' !important; border: 1px solid transparent !important; }' +
      '.accent-btn:hover { background: ' + p.priHover + ' !important; box-shadow: ' + hoverShadow + ' !important; }' +
      '.accent-badge, .accent-soft { background: ' + p.soft + ' !important; color: ' + p.text + ' !important; border: 1px solid ' + p.softBorder + ' !important; }' +
      '.accent-bar { background: linear-gradient(90deg, ' + p.priBg + ', ' + p.accent + ') !important; }' +
      'aside, #sidebar { background: ' + p.sidebarBg + ' !important; border-color: ' + p.border + ' !important; }' +
      '.nav-btn.active-nav { background: ' + p.soft + ' !important; color: ' + p.text + ' !important; border: 1px solid ' + p.softBorder + ' !important; font-weight: 700 !important; }' +
      '.nav-btn:not(.active-nav) { color: ' + p.textSecondary + ' !important; border: 1px solid transparent !important; }' +
      '.nav-btn:not(.active-nav):hover { background: ' + p.secBg + ' !important; color: ' + p.secText + ' !important; }' +
      'input:not([type="color"]), select, textarea { color: ' + (p.dark ? '#f1f5f9' : '#0f172a') + ' !important; }' +
      'input::placeholder, textarea::placeholder { color: ' + p.textMuted + ' !important; opacity: 0.85; }' +
      '::-webkit-scrollbar { width: 8px; height: 8px; }' +
      '::-webkit-scrollbar-track { background: transparent; }' +
      '::-webkit-scrollbar-thumb { background: ' + hsla(p.h, 30, 50, 0.25) + '; border-radius: 999px; }' +
      '::-webkit-scrollbar-thumb:hover { background: ' + hsla(p.h, 40, 55, 0.42) + '; }';
  }

  root.style.setProperty('--bg-app', p.bgSolid);
  root.style.setProperty('--bg-surface', p.cardBg);
  root.style.setProperty('--bg-subtle', p.subtleBg);
  root.style.setProperty('--bg-elevated', p.secBg);
  root.style.setProperty('--text-primary', p.dark ? '#f8fafc' : '#0f172a');
  root.style.setProperty('--text-secondary', p.textSecondary);
  root.style.setProperty('--text-muted', p.textMuted);
  root.style.setProperty('--border-color', p.border);
  root.style.setProperty('--accent', p.accent);
  root.style.setProperty('--accent-hover', p.accentHover);
  root.style.setProperty('--accent-text', p.text);
  root.style.setProperty('--accent-soft', p.soft);
  root.style.setProperty('--accent-border', p.softBorder);

  const hexLabel = document.getElementById('currentHexLabel');
  if (hexLabel) hexLabel.textContent = p.accent;
  const picker = document.getElementById('customColorPicker');
  if (picker && document.activeElement !== picker) picker.value = p.accent;

  const darkBtn = document.getElementById('modeDarkBtn');
  const lightBtn = document.getElementById('modeLightBtn');
  if (darkBtn && lightBtn) {
    darkBtn.className = p.dark
      ? 'py-3 px-4 rounded-xl text-sm font-semibold accent-btn cursor-pointer transition'
      : 'py-3 px-4 rounded-xl text-sm font-medium subtle-box cursor-pointer transition';
    lightBtn.className = !p.dark
      ? 'py-3 px-4 rounded-xl text-sm font-semibold accent-btn cursor-pointer transition'
      : 'py-3 px-4 rounded-xl text-sm font-medium subtle-box cursor-pointer transition';
  }

  renderColorPresets();
  renderUserAvatars();
}

function setThemeMode(mode) {
  state.appearance.mode = mode === 'light' ? 'light' : 'dark';
  saveState();
  applyAppearance();
}

function setAccentColor(hex) {
  if (!/^#[0-9A-Fa-f]{6}$/.test(hex)) return;
  state.appearance.accent = hex.toLowerCase();
  saveState();
  if (appearanceRafId) cancelAnimationFrame(appearanceRafId);
  appearanceRafId = requestAnimationFrame(function () {
    applyAppearance();
    appearanceRafId = null;
  });
}

function renderColorPresets() {
  const container = document.getElementById('colorPresets');
  if (!container) return;
  const presets = [
    { name: 'أزرق المنصة', hex: '#375b9a' },
    { name: 'تيل هادئ', hex: '#0f766e' },
    { name: 'أزرق ملكي', hex: '#2563eb' },
    { name: 'بنفسجي ناعم', hex: '#7c3aed' },
    { name: 'زمردي', hex: '#059669' },
    { name: 'عنابي هادئ', hex: '#be123c' }
  ];
  const current = (state.appearance.accent || DEFAULT_ACCENT_COLOR).toLowerCase();
  container.innerHTML = presets.map(c => {
    const active = c.hex.toLowerCase() === current;
    return `
      <button
        type="button"
        onclick="setAccentColor('${c.hex}')"
        title="${c.name}"
        class="flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-medium subtle-box cursor-pointer transition ${active ? 'ring-2' : 'opacity-85 hover:opacity-100'}"
        style="${active ? '--tw-ring-color: var(--accent);' : ''}"
      >
        <span class="w-3.5 h-3.5 rounded-full shrink-0" style="background:${c.hex};"></span>
        <span>${c.name}</span>
      </button>
    `;
  }).join('');
}

let toastTimeout;
function showToast(msg) {
  const toast = document.getElementById('toast');
  const label = document.getElementById('toastMessage');
  if (!toast || !label) return;
  label.textContent = msg;
  toast.classList.remove('hidden');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    toast.classList.add('hidden');
  }, 3200);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getAllLessons() {
  return [
    ...(STUDY_DATA.grammar || []),
    ...(STUDY_DATA.reading || []),
    ...(STUDY_DATA.listening || [])
  ];
}

function findLessonById(id) {
  return getAllLessons().find(l => l.id === id) || null;
}

function getSectionNameAr(section) {
  if (section === 'grammar') return 'القرامر';
  if (section === 'reading') return 'الريدنق';
  if (section === 'listening') return 'الاستماع';
  return 'القسم';
}

function getPlanNameAr(plan) {
  if (plan === 'week') return 'خطة أسبوع';
  if (plan === '15days') return 'خطة 15 يوم';
  return 'خطة شهر';
}

function getViewsParentContainer() {
  const dash = document.getElementById('view-dashboard');
  return dash ? dash.parentElement : document.querySelector('main');
}

function applySectionFade() {
  const parent = getViewsParentContainer();
  if (!parent) return;
  Array.from(parent.children).forEach(el => {
    if (el.tagName === 'SECTION') {
      el.classList.remove('section-fade');
      void el.offsetWidth;
      el.classList.add('section-fade');
    }
  });
}

function syncScreens() {
  const onboarding = document.getElementById('onboardingScreen');
  const mainApp = document.getElementById('mainApp');
  bindLogoutButtonEverywhere();
  renderUserAvatars();

  if (forceAuthGateScreen) {
    onboarding.classList.remove('hidden');
    mainApp.classList.add('hidden');
    setOnboardingStep('auth');
    updateAuthUI(currentUser);
    resetScrollToTop();
    return;
  }

  if (!state.onboarded) {
    onboarding.classList.remove('hidden');
    mainApp.classList.add('hidden');
    setOnboardingStep(currentUser || guestEnteredSetup ? 'profile' : 'auth');
    const def = getDefaultState();
    document.getElementById('userNameInput').value = state.profile.name || '';
    document.getElementById('examDateInput').value = state.profile.examDate || def.profile.examDate;
    selectOnboardingPlan(state.profile.plan || 'month');
    updateAuthUI(currentUser);
    resetScrollToTop();
  } else {
    onboarding.classList.add('hidden');
    mainApp.classList.remove('hidden');
    updateAuthUI(currentUser);
    renderAllViews();
    applySectionFade();
    resetScrollToTop();
  }
}

function selectOnboardingPlan(plan) {
  const validPlan = ['month', '15days', 'week'].includes(plan) ? plan : 'month';
  state.profile.plan = validPlan;
  const hiddenInput = document.getElementById('onboardingPlanInput');
  if (hiddenInput) hiddenInput.value = validPlan;

  document.querySelectorAll('.ob-plan-btn').forEach(btn => {
    const isSelected = btn.getAttribute('data-plan') === validPlan;
    btn.className = isSelected
      ? 'ob-plan-btn accent-btn rounded-xl py-2.5 px-2 text-xs font-semibold cursor-pointer transition text-center'
      : 'ob-plan-btn subtle-box rounded-xl py-2.5 px-2 text-xs font-semibold cursor-pointer transition text-center';
  });
}

function changeStudyPlan(plan) {
  const validPlan = ['month', '15days', 'week'].includes(plan) ? plan : 'month';
  state.profile.plan = validPlan;
  saveState();
  renderDashboard();
  renderSettingsProfileForm();
  renderProfileView();
  showToast(`تم التبديل إلى ${getPlanNameAr(validPlan)}`);
}

function navigateTo(navName) {
  activeNav = navName;
  ['dashboard', 'plan', 'mistakes', 'profile', 'settings'].forEach(name => {
    const el = document.getElementById(`view-${name}`);
    if (el) el.classList.toggle('hidden', name !== navName);
  });

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.classList.toggle('active-nav', btn.getAttribute('data-nav') === navName);
  });

  closeSidebar();
  renderAllViews();
  applySectionFade();
  resetScrollToTop();
}

function openSidebar() {
  document.getElementById('sidebar').classList.remove('translate-x-full');
  document.getElementById('sidebarBackdrop').classList.remove('hidden');
}

function closeSidebar() {
  document.getElementById('sidebar').classList.add('translate-x-full');
  document.getElementById('sidebarBackdrop').classList.add('hidden');
}

function getDaysRemaining(examDateStr) {
  if (!examDateStr) return 0;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const parts = examDateStr.split('-');
  const target = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  target.setHours(0, 0, 0, 0);
  return Math.ceil((target - today) / (1000 * 60 * 60 * 24));
}

function getTotalMistakesCount() {
  return (
    (state.mistakes.grammar?.length || 0) +
    (state.mistakes.reading?.length || 0) +
    (state.mistakes.listening?.length || 0)
  );
}

function calculateOverallProgress() {
  const allLessons = getAllLessons();
  const totalLessons = allLessons.length || 1;
  const completedLessonsCount = allLessons.filter(l => state.completedLessons.includes(l.id)).length;
  const completedQuizzesCount = allLessons.filter(l => state.completedQuizzes.includes(l.id)).length;

  const lessonScore = (completedLessonsCount / totalLessons) * 60;
  const quizScore = (completedQuizzesCount / totalLessons) * 40;
  const percent = Math.min(100, Math.round(lessonScore + quizScore));

  return {
    percent,
    completedLessonsCount,
    totalLessons: allLessons.length,
    completedQuizzesCount
  };
}

function getTodayTasksByPlan() {
  const grammar = STUDY_DATA.grammar || [];
  const reading = STUDY_DATA.reading || [];
  const listening = STUDY_DATA.listening || [];
  const plan = state.profile.plan || 'month';

  if (plan === 'week') {
    return [
      grammar[0],
      grammar[1],
      reading[0],
      listening[0]
    ].filter(Boolean);
  }

  if (plan === '15days') {
    return [
      grammar[0],
      grammar[1],
      reading[0],
      reading[1],
      listening[0]
    ].filter(Boolean);
  }

  return [
    grammar[0],
    reading[0],
    listening[0]
  ].filter(Boolean);
}

function renderAllViews() {
  renderUserAvatars();
  renderSidebarMeta();
  renderDashboard();
  renderPlanView();
  renderMistakesView();
  renderProfileView();
  renderSettingsProfileForm();
  renderResetCodeBox();
}

function renderSidebarMeta() {
  document.getElementById('sidebarExamDate').textContent = state.profile.examDate || '—';
  document.getElementById('sidebarMistakesTotal').textContent = getTotalMistakesCount();

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.classList.toggle('active-nav', btn.getAttribute('data-nav') === activeNav);
  });
}

function renderDashboard() {
  const name = state.profile.name || 'بطل ستيب';
  document.getElementById('greetingTitle').textContent = `مرحبا ${name}.`;

  const activePlan = state.profile.plan || 'month';
  const planSubtitleEl = document.getElementById('activePlanSubtitle');
  if (planSubtitleEl) planSubtitleEl.textContent = getPlanNameAr(activePlan);

  document.querySelectorAll('.dash-plan-btn').forEach(btn => {
    const isCurrent = btn.getAttribute('data-dash-plan') === activePlan;
    btn.className = isCurrent
      ? 'dash-plan-btn px-3 py-1.5 rounded-lg text-xs font-semibold accent-btn cursor-pointer transition'
      : 'dash-plan-btn px-3 py-1.5 rounded-lg text-xs font-medium elevated-box cursor-pointer transition';
  });

  const days = getDaysRemaining(state.profile.examDate);
  const numEl = document.getElementById('daysRemainingNum');
  const labelEl = document.getElementById('daysRemainingLabel');
  const mobileBadge = document.getElementById('mobileDaysBadge');
  const captionEl = document.getElementById('examDateCaption');

  if (days > 0) {
    numEl.textContent = days;
    labelEl.textContent = days === 1 ? 'يوم متبقٍ' : 'أيام متبقية';
    mobileBadge.textContent = `متبقي ${days} يوم`;
    captionEl.textContent = `موعد الاختبار: ${state.profile.examDate}`;
  } else if (days === 0) {
    numEl.textContent = 'اليوم';
    labelEl.textContent = 'موعد الاختبار';
    mobileBadge.textContent = 'اختبارك اليوم';
    captionEl.textContent = `بالتوفيق في اختبار اليوم (${state.profile.examDate})`;
  } else {
    numEl.textContent = Math.abs(days);
    labelEl.textContent = 'يوم منذ موعد الاختبار';
    mobileBadge.textContent = 'مراجعة ستيب';
    captionEl.textContent = `كان الموعد المحدد: ${state.profile.examDate}`;
  }

  const prog = calculateOverallProgress();
  document.getElementById('overallProgressText').textContent = `${prog.percent}%`;
  document.getElementById('overallProgressBar').style.width = `${prog.percent}%`;
  document.getElementById('progressBreakdown').innerHTML = `
    <span>الدروس المنجزة: <strong>${prog.completedLessonsCount}</strong> من ${prog.totalLessons}</span>
    <span>•</span>
    <span>اختبارات الدروس المحلولة: <strong>${prog.completedQuizzesCount}</strong> من ${prog.totalLessons}</span>
    <span>•</span>
    <span>الأخطاء المسجلة: <strong>${getTotalMistakesCount()}</strong></span>
  `;

  const tasks = getTodayTasksByPlan();
  const doneTasksCount = tasks.filter(t => state.completedLessons.includes(t.id)).length;
  document.getElementById('todayTasksBadge').textContent = `${getPlanNameAr(activePlan)} • ${doneTasksCount} من ${tasks.length} مكتمل`;

  const listEl = document.getElementById('todayTasksList');
  listEl.innerHTML = tasks.map(lesson => {
    const isDone = state.completedLessons.includes(lesson.id);
    const quizDone = state.completedQuizzes.includes(lesson.id);
    return `
      <div class="subtle-box rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div class="space-y-1">
          <div class="flex flex-wrap items-center gap-2">
            <span class="accent-badge text-[11px] font-semibold px-2.5 py-0.5 rounded-full">${getSectionNameAr(lesson.section)}</span>
            <span class="text-xs" style="color: var(--text-muted);">${escapeHtml(lesson.duration)}</span>
            ${isDone ? `<span class="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-500">مكتمل</span>` : ''}
            ${quizDone ? `<span class="text-[11px] font-semibold px-2 py-0.5 rounded-full accent-badge">تم حل الكويز</span>` : ''}
          </div>
          <div class="font-bold text-sm sm:text-base">${escapeHtml(lesson.title)}</div>
          <div class="text-xs" style="color: var(--text-secondary);">${escapeHtml(lesson.summary)}</div>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onclick="openLessonInPlan('${lesson.section}', '${lesson.id}')"
            class="elevated-box px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer"
          >
            فتح الدرس
          </button>
          <button
            type="button"
            onclick="startLessonQuiz('${lesson.id}')"
            class="accent-btn px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer"
          >
            اختبار الدرس
          </button>
        </div>
      </div>
    `;
  }).join('');
}

function switchPlanSection(section) {
  activePlanSection = section;
  expandedLessonId = null;
  renderPlanView();
  applySectionFade();
}

function openLessonInPlan(section, lessonId) {
  activeNav = 'plan';
  activePlanSection = section;
  expandedLessonId = lessonId;

  ['dashboard', 'plan', 'mistakes', 'profile', 'settings'].forEach(name => {
    const el = document.getElementById(`view-${name}`);
    if (el) el.classList.toggle('hidden', name !== 'plan');
  });

  renderAllViews();
  applySectionFade();
  resetScrollToTop();
}

function toggleExpandLesson(lessonId) {
  expandedLessonId = expandedLessonId === lessonId ? null : lessonId;
  renderPlanView();
}

function renderPlanView() {
  document.querySelectorAll('.plan-tab-btn').forEach(btn => {
    const active = btn.getAttribute('data-section-tab') === activePlanSection;
    btn.className = active
      ? 'plan-tab-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-bold accent-btn cursor-pointer transition text-center'
      : 'plan-tab-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-medium subtle-box cursor-pointer transition text-center';
  });

  const lessons = STUDY_DATA[activePlanSection] || [];
  const container = document.getElementById('planSectionList');

  container.innerHTML = lessons.map((lesson, idx) => {
    const isExpanded = expandedLessonId === lesson.id;
    const isCompleted = state.completedLessons.includes(lesson.id);
    const isQuizDone = state.completedQuizzes.includes(lesson.id);

    return `
      <div class="surface-card rounded-2xl overflow-hidden transition">
        <button
          type="button"
          onclick="toggleExpandLesson('${lesson.id}')"
          class="w-full p-4 sm:p-5 flex items-center justify-between gap-3 text-right cursor-pointer"
        >
          <div class="space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-xs font-mono px-2 py-0.5 rounded-md elevated-box">0${idx + 1}</span>
              <span class="text-xs" style="color: var(--text-muted);">${escapeHtml(lesson.duration)}</span>
              ${isCompleted ? `<span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-500">مكتمل</span>` : ''}
              ${isQuizDone ? `<span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full accent-badge">اختبار محلول</span>` : ''}
            </div>
            <div class="font-bold text-base">${escapeHtml(lesson.title)}</div>
            <div class="text-xs sm:text-sm" style="color: var(--text-secondary);">${escapeHtml(lesson.summary)}</div>
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <span class="text-xs font-medium hidden sm:inline" style="color: var(--accent-text);">
              ${isExpanded ? 'إخفاء المحتوى' : 'عرض المحتوى'}
            </span>
            <svg class="w-5 h-5 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
            </svg>
          </div>
        </button>

        ${isExpanded ? renderExpandedLessonContent(lesson, isCompleted) : ''}
      </div>
    `;
  }).join('');
}

function renderExpandedLessonContent(lesson, isCompleted) {
  let bodyHtml = '';

  if (lesson.section === 'grammar') {
    bodyHtml = `
      <div class="subtle-box rounded-xl p-4 space-y-2">
        <div class="text-xs font-bold" style="color: var(--accent-text);">القاعدة والملخص</div>
        <p class="text-sm leading-relaxed">${escapeHtml(lesson.explanation)}</p>
      </div>
      <div class="space-y-2.5">
        <div class="text-xs font-bold" style="color: var(--text-secondary);">أمثلة تطبيقية</div>
        ${(lesson.examples || []).map(ex => `
          <div class="subtle-box rounded-xl p-3.5 space-y-1">
            <div class="font-semibold text-sm text-left" dir="ltr">${escapeHtml(ex.en)}</div>
            <div class="text-xs" style="color: var(--text-secondary);">${escapeHtml(ex.ar)}</div>
            <div class="text-xs" style="color: var(--accent-text);">السبب: ${escapeHtml(ex.note)}</div>
          </div>
        `).join('')}
      </div>
    `;
  } else if (lesson.section === 'reading') {
    bodyHtml = `
      <div class="subtle-box rounded-xl p-4 space-y-2">
        <div class="flex items-center justify-between">
          <span class="text-xs font-bold" style="color: var(--accent-text);">النص القرائي (Reading Passage)</span>
          <span class="text-[11px]" style="color: var(--text-muted);">اقرأ بتركيز ثم انتقل للاختبار</span>
        </div>
        <p class="text-sm leading-8 text-left" dir="ltr">${escapeHtml(lesson.passage)}</p>
      </div>
      <div class="subtle-box rounded-xl p-4 space-y-1.5">
        <div class="text-xs font-bold" style="color: var(--accent-text);">الفكرة العامة والترجمة المختصرة</div>
        <p class="text-xs sm:text-sm leading-relaxed" style="color: var(--text-secondary);">${escapeHtml(lesson.arabicSummary)}</p>
      </div>
    `;
  } else if (lesson.section === 'listening') {
    const listened = state.listenedLessons.includes(lesson.id);
    bodyHtml = `
      <div class="subtle-box rounded-xl p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs font-bold" style="color: var(--accent-text);">جلسة الاستماع التفاعلية</span>
          <span id="listenStatus-${lesson.id}" class="text-xs px-2.5 py-0.5 rounded-full ${listened ? 'bg-emerald-500/15 text-emerald-500 font-semibold' : 'elevated-box'}">
            ${listened ? 'تم الاستماع' : 'لم يتم الاستماع بعد'}
          </span>
        </div>
        <p class="text-xs leading-relaxed" style="color: var(--text-secondary);">
          استمع للنص الإنجليزي أولاً وحاول فهم المعنى العام قبل قراءة التفريغ النصي.
        </p>
        <div class="flex flex-wrap gap-2">
          <button
            type="button"
            onclick="playListeningAudio('${lesson.id}')"
            class="accent-btn px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer"
          >
            تشغيل الاستماع
          </button>
          <button
            type="button"
            onclick="stopListeningAudio()"
            class="elevated-box px-3.5 py-2 rounded-xl text-xs font-medium cursor-pointer"
          >
            إيقاف الصوت
          </button>
          <button
            type="button"
            onclick="toggleTranscriptBox('${lesson.id}')"
            class="elevated-box px-3.5 py-2 rounded-xl text-xs font-medium cursor-pointer"
          >
            إظهار / إخفاء النص
          </button>
        </div>
        <div id="transcriptBox-${lesson.id}" class="hidden pt-3 border-t space-y-2" style="border-color: var(--border-color);">
          <div class="text-xs font-bold" style="color: var(--accent-text);">النص الإنجليزي (Transcript):</div>
          <p class="text-sm leading-relaxed text-left" dir="ltr">${escapeHtml(lesson.transcript)}</p>
          <p class="text-xs leading-relaxed" style="color: var(--text-secondary);">الترجمة: ${escapeHtml(lesson.arabicSummary)}</p>
        </div>
      </div>
    `;
  }

  return `
    <div class="px-4 sm:px-5 pb-5 pt-2 border-t space-y-4" style="border-color: var(--border-color);">
      ${bodyHtml}
      <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
        <button
          type="button"
          onclick="toggleLessonCompleted('${lesson.id}')"
          class="px-4 py-2.5 rounded-xl text-xs font-semibold cursor-pointer transition ${isCompleted ? 'bg-emerald-500/15 text-emerald-500 border border-emerald-500/30' : 'elevated-box'}"
        >
          ${isCompleted ? 'مكتمل (إلغاء الإكمال)' : 'تحديد الدرس كمكتمل'}
        </button>

        <button
          type="button"
          onclick="startLessonQuiz('${lesson.id}')"
          class="accent-btn px-5 py-2.5 rounded-xl text-xs font-semibold cursor-pointer"
        >
          بدء اختبار الدرس (${(lesson.quiz || []).length} أسئلة)
        </button>
      </div>
    </div>
  `;
}

function toggleLessonCompleted(lessonId) {
  const idx = state.completedLessons.indexOf(lessonId);
  if (idx > -1) {
    state.completedLessons.splice(idx, 1);
    showToast('تم إلغاء إكمال الدرس.');
  } else {
    state.completedLessons.push(lessonId);
    showToast('تم تحديد الدرس كمكتمل.');
  }
  saveState();
  renderAllViews();
}

function playListeningAudio(lessonId) {
  const lesson = findLessonById(lessonId);
  if (!lesson || !lesson.transcript) return;

  if (!state.listenedLessons.includes(lessonId)) {
    state.listenedLessons.push(lessonId);
    saveState();
    const badge = document.getElementById(`listenStatus-${lessonId}`);
    if (badge) {
      badge.textContent = 'تم الاستماع';
      badge.className = 'text-xs px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-500 font-semibold';
    }
  }

  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(lesson.transcript);
    utter.lang = 'en-US';
    utter.rate = 0.95;
    window.speechSynthesis.speak(utter);
    showToast('جاري تشغيل النص الصوتي...');
  } else {
    document.getElementById(`transcriptBox-${lessonId}`)?.classList.remove('hidden');
    showToast('المتصفح لا يدعم النطق الصوتي؛ تم إظهار النص للقراءة.');
  }
}

function stopListeningAudio() {
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

function toggleTranscriptBox(lessonId) {
  const box = document.getElementById(`transcriptBox-${lessonId}`);
  if (box) box.classList.toggle('hidden');
}

function startLessonQuiz(lessonId) {
  const lesson = findLessonById(lessonId);
  if (!lesson || !lesson.quiz || !lesson.quiz.length) {
    showToast('لا توجد أسئلة متاحة لهذا الدرس.');
    return;
  }

  pendingCompleteLessonId = lesson.id;
  openQuizRunner({
    mode: 'lesson',
    section: lesson.section,
    lessonId: lesson.id,
    title: `اختبار درس: ${lesson.title}`,
    questions: lesson.quiz.map((q, i) => ({
      id: `${lesson.id}-q${i}`,
      section: lesson.section,
      lessonId: lesson.id,
      lessonTitle: lesson.title,
      prompt: q.q,
      options: q.options,
      answerIndex: q.answer,
      explanation: q.explanation
    }))
  });
}

function switchMistakeTab(section) {
  activeMistakeTab = section;
  renderMistakesView();
  applySectionFade();
}

function launchMistakeSectionQuiz() {
  const section = activeMistakeTab;
  const items = state.mistakes[section] || [];
  if (!items.length) {
    showToast(`لا توجد أخطاء مسجلة في قسم ${getSectionNameAr(section)} حالياً.`);
    return;
  }

  pendingCompleteLessonId = null;
  openQuizRunner({
    mode: 'mistakes',
    section,
    lessonId: null,
    title: `كويز أخطاء ${getSectionNameAr(section)}`,
    questions: items.map(m => ({
      id: m.id,
      section: m.section || section,
      lessonId: m.lessonId,
      lessonTitle: m.lessonTitle,
      prompt: m.prompt,
      options: m.options,
      answerIndex: m.answerIndex,
      explanation: m.explanation
    }))
  });
}

function renderMistakesView() {
  const gCount = state.mistakes.grammar?.length || 0;
  const rCount = state.mistakes.reading?.length || 0;
  const lCount = state.mistakes.listening?.length || 0;

  document.getElementById('count-mistake-grammar').textContent = gCount;
  document.getElementById('count-mistake-reading').textContent = rCount;
  document.getElementById('count-mistake-listening').textContent = lCount;

  document.querySelectorAll('.mistake-tab-btn').forEach(btn => {
    const active = btn.getAttribute('data-mistake-tab') === activeMistakeTab;
    btn.className = active
      ? 'mistake-tab-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-bold accent-btn cursor-pointer transition flex items-center justify-center gap-2'
      : 'mistake-tab-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-medium subtle-box cursor-pointer transition flex items-center justify-center gap-2';
  });

  const items = state.mistakes[activeMistakeTab] || [];
  const container = document.getElementById('mistakeSectionItems');

  if (!items.length) {
    container.innerHTML = `
      <div class="surface-card rounded-2xl p-8 text-center space-y-2">
        <div class="font-bold text-base">لا توجد أخطاء في قسم ${getSectionNameAr(activeMistakeTab)}</div>
        <p class="text-xs sm:text-sm" style="color: var(--text-secondary);">
          أي سؤال تخطئ فيه أثناء اختبارات ${getSectionNameAr(activeMistakeTab)} سيُحفظ هنا تلقائياً لتتدرب عليه لاحقاً.
        </p>
      </div>
    `;
    return;
  }

  container.innerHTML = items.map((m, idx) => {
    const correctText = m.options?.[m.answerIndex] ?? '';
    const chosenText = typeof m.chosenIndex === 'number' ? (m.options?.[m.chosenIndex] ?? '—') : '—';
    return `
      <div class="surface-card rounded-2xl p-5 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="accent-badge text-xs font-semibold px-2.5 py-0.5 rounded-full">${getSectionNameAr(activeMistakeTab)}</span>
            <span class="text-xs" style="color: var(--text-muted);">${escapeHtml(m.lessonTitle || '')}</span>
          </div>
          <button
            type="button"
            onclick="removeMistakeItem('${activeMistakeTab}', '${m.id}')"
            class="text-xs px-3 py-1 rounded-lg subtle-box hover:text-rose-500 cursor-pointer"
          >
            حذف من البنك
          </button>
        </div>

        <div class="font-bold text-sm sm:text-base text-left" dir="ltr">${idx + 1}. ${escapeHtml(m.prompt)}</div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
          <div class="rounded-xl p-3 bg-rose-500/10 border border-rose-500/30">
            <span style="color: var(--text-muted);">إجابتك السابقة:</span>
            <div class="font-semibold text-rose-500 mt-0.5 text-left" dir="ltr">${escapeHtml(chosenText)}</div>
          </div>
          <div class="rounded-xl p-3 bg-emerald-500/10 border border-emerald-500/30">
            <span style="color: var(--text-muted);">الإجابة الصحيحة:</span>
            <div class="font-semibold text-emerald-500 mt-0.5 text-left" dir="ltr">${escapeHtml(correctText)}</div>
          </div>
        </div>

        <div class="subtle-box rounded-xl p-3 text-xs leading-relaxed" style="color: var(--text-secondary);">
          <strong style="color: var(--accent-text);">الشرح:</strong> ${escapeHtml(m.explanation)}
        </div>
      </div>
    `;
  }).join('');
}

function recordMistake(question, chosenIndex) {
  const sec = ['grammar', 'reading', 'listening'].includes(question.section) ? question.section : 'grammar';
  const arr = state.mistakes[sec];
  const existingIdx = arr.findIndex(item => item.prompt === question.prompt);

  const entry = {
    id: existingIdx > -1 ? arr[existingIdx].id : `err-${sec}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    section: sec,
    lessonId: question.lessonId || '',
    lessonTitle: question.lessonTitle || getSectionNameAr(sec),
    prompt: question.prompt,
    options: question.options,
    answerIndex: question.answerIndex,
    chosenIndex,
    explanation: question.explanation,
    updatedAt: new Date().toISOString()
  };

  if (existingIdx > -1) {
    arr[existingIdx] = entry;
  } else {
    arr.unshift(entry);
  }
}

function resolveMistakeIfCorrect(question) {
  const sec = ['grammar', 'reading', 'listening'].includes(question.section) ? question.section : 'grammar';
  const beforeLen = state.mistakes[sec].length;
  state.mistakes[sec] = state.mistakes[sec].filter(item => item.prompt !== question.prompt);
  return state.mistakes[sec].length < beforeLen;
}

function removeMistakeItem(section, id) {
  state.mistakes[section] = (state.mistakes[section] || []).filter(item => item.id !== id);
  saveState();
  renderMistakesView();
  renderSidebarMeta();
  showToast('تم حذف السؤال من بنك الأخطاء.');
}

function openQuizRunner(config) {
  stopListeningAudio();
  runnerSession = {
    mode: config.mode,
    section: config.section,
    lessonId: config.lessonId,
    title: config.title,
    questions: config.questions,
    currentIndex: 0,
    selections: {},
    submitted: {},
    finished: false
  };

  runnerElapsedSeconds = 0;
  clearInterval(runnerTimerInterval);
  runnerTimerInterval = setInterval(() => {
    runnerElapsedSeconds++;
    updateRunnerTimerLabel();
  }, 1000);

  document.getElementById('quizRunnerModal').classList.remove('hidden');
  updateRunnerTimerLabel();
  renderRunnerQuestion();
}

function closeQuizRunner() {
  clearInterval(runnerTimerInterval);
  stopListeningAudio();
  runnerSession = null;
  pendingCompleteLessonId = null;
  document.getElementById('quizRunnerModal').classList.add('hidden');
  renderAllViews();
}

function updateRunnerTimerLabel() {
  const mins = String(Math.floor(runnerElapsedSeconds / 60)).padStart(2, '0');
  const secs = String(runnerElapsedSeconds % 60).padStart(2, '0');
  const el = document.getElementById('runnerTimer');
  if (el) el.textContent = `${mins}:${secs}`;
}

function renderRunnerQuestion() {
  if (!runnerSession) return;

  if (runnerSession.finished) {
    renderRunnerSummary();
    return;
  }

  const q = runnerSession.questions[runnerSession.currentIndex];
  const total = runnerSession.questions.length;
  const idx = runnerSession.currentIndex;
  const chosen = runnerSession.selections[idx];
  const isSubmitted = Boolean(runnerSession.submitted[idx]);

  document.getElementById('runnerSectionBadge').textContent =
    runnerSession.mode === 'mistakes'
      ? `أخطاء ${getSectionNameAr(runnerSession.section)}`
      : getSectionNameAr(q.section);
  document.getElementById('runnerProgressLabel').textContent = `السؤال ${idx + 1} من ${total}`;
  document.getElementById('runnerTitle').textContent = runnerSession.title;

  const markBtn = document.getElementById('runnerMarkLessonBtn');
  if (runnerSession.lessonId) {
    markBtn.classList.remove('hidden');
    const alreadyDone = state.completedLessons.includes(runnerSession.lessonId);
    markBtn.textContent = alreadyDone ? 'الدرس مكتمل ✓' : 'تحديد الدرس كمكتمل';
  } else {
    markBtn.classList.add('hidden');
  }

  document.getElementById('runnerPrevBtn').disabled = idx === 0;
  document.getElementById('runnerPrevBtn').classList.toggle('opacity-40', idx === 0);

  const nextBtn = document.getElementById('runnerNextBtn');
  nextBtn.textContent = idx === total - 1 ? 'إنهاء الاختبار وعرض النتيجة' : 'السؤال التالي';

  const body = document.getElementById('runnerBody');
  body.innerHTML = `
    <div class="space-y-2">
      <div class="text-xs font-medium" style="color: var(--text-muted);">${escapeHtml(q.lessonTitle || '')}</div>
      <h3 class="text-base sm:text-lg font-bold leading-relaxed text-left" dir="ltr">${idx + 1}. ${escapeHtml(q.prompt)}</h3>
    </div>

    <div class="space-y-2.5">
      ${(q.options || []).map((opt, oIdx) => {
        let stateClass = 'subtle-box hover:opacity-95';
        if (isSubmitted) {
          if (oIdx === q.answerIndex) {
            stateClass = 'bg-emerald-500/15 border border-emerald-500 text-emerald-500 font-semibold';
          } else if (oIdx === chosen && oIdx !== q.answerIndex) {
            stateClass = 'bg-rose-500/15 border border-rose-500 text-rose-500 font-semibold';
          } else {
            stateClass = 'subtle-box opacity-60';
          }
        } else if (chosen === oIdx) {
          stateClass = 'accent-soft font-semibold';
        }

        return `
          <button
            type="button"
            onclick="selectRunnerOption(${oIdx})"
            class="w-full p-3.5 rounded-xl text-left text-sm flex items-center justify-between gap-3 cursor-pointer transition ${stateClass}"
            dir="ltr"
          >
            <span>${escapeHtml(opt)}</span>
            <span class="text-xs font-mono opacity-75">${['A', 'B', 'C', 'D'][oIdx] || ''}</span>
          </button>
        `;
      }).join('')}
    </div>

    <div class="flex flex-wrap items-center gap-3 pt-1">
      <button
        type="button"
        onclick="submitCurrentRunnerAnswer()"
        class="accent-btn px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer"
      >
        ${isSubmitted ? 'تم التحقق من الإجابة' : 'تحقق من الإجابة'}
      </button>
      ${!isSubmitted ? `<span class="text-xs" style="color: var(--text-muted);">اختر إجابة ثم اضغط تحقق، أو انتقل للسؤال التالي وسيتم تصحيحه تلقائياً.</span>` : ''}
    </div>

    ${isSubmitted ? `
      <div class="rounded-xl p-4 space-y-1.5 ${chosen === q.answerIndex ? 'bg-emerald-500/10 border border-emerald-500/30' : 'bg-rose-500/10 border border-rose-500/30'}">
        <div class="text-xs font-bold ${chosen === q.answerIndex ? 'text-emerald-500' : 'text-rose-500'}">
          ${chosen === q.answerIndex ? 'إجابة صحيحة' : 'إجابة غير صحيحة — تم حفظ السؤال في بنك أخطاء القسم'}
        </div>
        <p class="text-xs sm:text-sm leading-relaxed" style="color: var(--text-secondary);">${escapeHtml(q.explanation)}</p>
      </div>
    ` : ''}
  `;
}

function selectRunnerOption(optionIndex) {
  if (!runnerSession || runnerSession.finished) return;
  const idx = runnerSession.currentIndex;
  if (runnerSession.submitted[idx]) return;
  runnerSession.selections[idx] = optionIndex;
  renderRunnerQuestion();
}

function submitCurrentRunnerAnswer() {
  if (!runnerSession || runnerSession.finished) return true;
  const idx = runnerSession.currentIndex;
  const chosen = runnerSession.selections[idx];

  if (typeof chosen !== 'number') {
    showToast('اختر إجابة أولاً قبل التحقق.');
    return false;
  }

  if (!runnerSession.submitted[idx]) {
    runnerSession.submitted[idx] = true;
    const q = runnerSession.questions[idx];
    if (chosen !== q.answerIndex) {
      recordMistake(q, chosen);
    } else if (runnerSession.mode === 'mistakes') {
      resolveMistakeIfCorrect(q);
    }
    saveState();
  }

  renderRunnerQuestion();
  return true;
}

function runnerPrevQuestion() {
  if (!runnerSession || runnerSession.finished) return;
  if (runnerSession.currentIndex > 0) {
    runnerSession.currentIndex--;
    renderRunnerQuestion();
  }
}

function runnerNextQuestion() {
  if (!runnerSession) return;
  if (runnerSession.finished) {
    closeQuizRunner();
    return;
  }

  const idx = runnerSession.currentIndex;
  const chosen = runnerSession.selections[idx];

  if (typeof chosen === 'number' && !runnerSession.submitted[idx]) {
    const q = runnerSession.questions[idx];
    runnerSession.submitted[idx] = true;
    if (chosen !== q.answerIndex) {
      recordMistake(q, chosen);
    } else if (runnerSession.mode === 'mistakes') {
      resolveMistakeIfCorrect(q);
    }
    saveState();
  }

  if (idx < runnerSession.questions.length - 1) {
    runnerSession.currentIndex++;
    renderRunnerQuestion();
  } else {
    finishRunnerSession();
  }
}

function runnerToggleCurrentLessonComplete() {
  if (!runnerSession || !runnerSession.lessonId) return;
  toggleLessonCompleted(runnerSession.lessonId);
  renderRunnerQuestion();
}

function finishRunnerSession() {
  if (!runnerSession) return;
  runnerSession.finished = true;

  let correctCount = 0;
  runnerSession.questions.forEach((q, idx) => {
    const chosen = runnerSession.selections[idx];
    if (typeof chosen === 'number' && !runnerSession.submitted[idx]) {
      runnerSession.submitted[idx] = true;
      if (chosen !== q.answerIndex) {
        recordMistake(q, chosen);
      } else if (runnerSession.mode === 'mistakes') {
        resolveMistakeIfCorrect(q);
      }
    }
    if (chosen === q.answerIndex) {
      correctCount++;
    }
  });

  if (runnerSession.mode === 'lesson' && runnerSession.lessonId) {
    if (!state.completedQuizzes.includes(runnerSession.lessonId)) {
      state.completedQuizzes.push(runnerSession.lessonId);
    }
  }

  saveState();
  renderRunnerSummary(correctCount);
}

function renderRunnerSummary(explicitCorrectCount) {
  const total = runnerSession.questions.length;
  let correct = typeof explicitCorrectCount === 'number' ? explicitCorrectCount : 0;
  if (typeof explicitCorrectCount !== 'number') {
    runnerSession.questions.forEach((q, idx) => {
      if (runnerSession.selections[idx] === q.answerIndex) correct++;
    });
  }

  const percent = total ? Math.round((correct / total) * 100) : 0;
  const canMarkLesson = runnerSession.lessonId && !state.completedLessons.includes(runnerSession.lessonId);

  document.getElementById('runnerProgressLabel').textContent = 'النتيجة النهائية';
  document.getElementById('runnerNextBtn').textContent = 'العودة للمنصة';

  document.getElementById('runnerBody').innerHTML = `
    <div class="text-center space-y-3 py-4">
      <span class="accent-badge text-xs font-semibold px-3 py-1 rounded-full">اكتمل الاختبار</span>
      <h3 class="text-2xl font-bold">نتيجتك: ${correct} من ${total} (${percent}%)</h3>
      <p class="text-xs sm:text-sm max-w-md mx-auto leading-relaxed" style="color: var(--text-secondary);">
        تم حفظ تقدمك وتحديث بنك الأخطاء الخاص بالقسم تلقائياً.
      </p>
    </div>

    ${canMarkLesson ? `
      <div class="subtle-box rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div class="font-bold text-sm">هل أتممت مذاكرة هذا الدرس؟</div>
          <div class="text-xs" style="color: var(--text-secondary);">يمكنك تحديد الدرس كمكتمل الآن ليُحسب ضمن نسبة تقدمك.</div>
        </div>
        <button
          type="button"
          onclick="completePendingLessonFromSummary()"
          class="accent-btn px-4 py-2.5 rounded-xl text-xs font-semibold cursor-pointer shrink-0"
        >
          تحديد الدرس كمكتمل
        </button>
      </div>
    ` : ''}

    <div class="space-y-3 pt-2">
      <div class="text-xs font-bold" style="color: var(--text-secondary);">مراجعة الأسئلة</div>
      ${runnerSession.questions.map((q, idx) => {
        const chosen = runnerSession.selections[idx];
        const isRight = chosen === q.answerIndex;
        return `
          <div class="subtle-box rounded-xl p-4 space-y-1.5">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-bold ${isRight ? 'text-emerald-500' : 'text-rose-500'}">
                ${isRight ? 'صحيح' : 'خطأ'}
              </span>
              <span class="text-[11px]" style="color: var(--text-muted);">سؤال ${idx + 1}</span>
            </div>
            <div class="text-sm font-semibold text-left" dir="ltr">${escapeHtml(q.prompt)}</div>
            <div class="text-xs text-emerald-500 text-left" dir="ltr">الإجابة الصحيحة: ${escapeHtml(q.options[q.answerIndex])}</div>
            <div class="text-xs" style="color: var(--text-secondary);">${escapeHtml(q.explanation)}</div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function completePendingLessonFromSummary() {
  const targetId = pendingCompleteLessonId || runnerSession?.lessonId;
  if (!targetId) return;
  if (!state.completedLessons.includes(targetId)) {
    state.completedLessons.push(targetId);
    saveState();
    showToast('تم تحديد الدرس كمكتمل.');
  }
  renderRunnerSummary();
}

function renderProfileView() {
  const name = state.profile.name || 'بطل ستيب';
  const prog = calculateOverallProgress();
  const profileNameEl = document.getElementById('profileDisplayName');
  const profileBadgeEl = document.getElementById('profileAccountTypeBadge');
  const lessonsEl = document.getElementById('profileCompletedLessonsCount');
  const quizzesEl = document.getElementById('profileCompletedQuizzesCount');
  const mistakesEl = document.getElementById('profileMistakesCount');
  const nameInput = document.getElementById('profileNameInput');
  const dateInput = document.getElementById('profileExamDateInput');
  const planSelect = document.getElementById('profilePlanSelect');

  if (profileNameEl) profileNameEl.textContent = name;
  if (profileBadgeEl) {
    profileBadgeEl.textContent = currentUser && !isSigningOut ? (currentUser.email || 'حساب متصل') : 'وضع الزائر';
  }
  if (lessonsEl) lessonsEl.textContent = `${prog.completedLessonsCount} / ${prog.totalLessons}`;
  if (quizzesEl) quizzesEl.textContent = `${prog.completedQuizzesCount} / ${prog.totalLessons}`;
  if (mistakesEl) mistakesEl.textContent = getTotalMistakesCount();

  if (nameInput && document.activeElement !== nameInput) {
    nameInput.value = state.profile.name || '';
  }
  if (dateInput && document.activeElement !== dateInput) {
    dateInput.value = state.profile.examDate || '';
  }
  if (planSelect && document.activeElement !== planSelect) {
    planSelect.value = state.profile.plan || 'month';
  }

  renderUserAvatars();
}

function renderSettingsProfileForm() {
  const nameEl = document.getElementById('settingsNameInput');
  const dateEl = document.getElementById('settingsDateInput');
  const planEl = document.getElementById('settingsPlanSelect');
  if (nameEl) nameEl.value = state.profile.name || '';
  if (dateEl) dateEl.value = state.profile.examDate || '';
  if (planEl) planEl.value = state.profile.plan || 'month';
}

function encodeTransferCode(obj) {
  const jsonStr = JSON.stringify(obj);
  const bytes = new TextEncoder().encode(jsonStr);
  let bin = '';
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return 'STEP1.' + btoa(bin);
}

function decodeTransferCode(codeStr) {
  const clean = (codeStr || '').trim();
  if (!clean) throw new Error('EMPTY');
  const rawBase64 = clean.startsWith('STEP1.') ? clean.slice(6) : clean;
  const bin = atob(rawBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const jsonStr = new TextDecoder().decode(bytes);
  return JSON.parse(jsonStr);
}

function generateTransferCode() {
  const payload = {
    v: 1,
    exportedAt: new Date().toISOString(),
    state
  };
  const code = encodeTransferCode(payload);
  const box = document.getElementById('exportTransferCodeBox');
  box.value = code;
  box.select();
  showToast('تم توليد كود التقدم بنجاح.');
}

function copyTransferCode() {
  const box = document.getElementById('exportTransferCodeBox');
  if (!box.value) {
    generateTransferCode();
  }
  box.select();
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(box.value).then(() => {
      showToast('تم نسخ كود التقدم إلى الحافظة.');
    }).catch(() => {
      document.execCommand('copy');
      showToast('تم نسخ كود التقدم.');
    });
  } else {
    document.execCommand('copy');
    showToast('تم نسخ كود التقدم.');
  }
}

function importProgressFromInput(inputId) {
  const el = document.getElementById(inputId);
  if (!el) return;

  try {
    const decoded = decodeTransferCode(el.value);
    const incomingState = decoded && decoded.state ? decoded.state : decoded;
    if (!incomingState || typeof incomingState !== 'object' || !incomingState.profile) {
      throw new Error('INVALID');
    }

    const def = getDefaultState();
    state = sanitizeStateObject({
      ...def,
      ...incomingState,
      onboarded: true,
      profile: { ...def.profile, ...incomingState.profile },
      appearance: { ...def.appearance, ...(incomingState.appearance || {}) },
      mistakes: {
        grammar: Array.isArray(incomingState.mistakes?.grammar) ? incomingState.mistakes.grammar : [],
        reading: Array.isArray(incomingState.mistakes?.reading) ? incomingState.mistakes.reading : [],
        listening: Array.isArray(incomingState.mistakes?.listening) ? incomingState.mistakes.listening : []
      }
    });

    forceAuthGateScreen = false;
    saveState();
    applyAppearance();
    renderUserAvatars();
    syncScreens();
    el.value = '';
    showToast('تم استيراد التقدم واستعادته بنجاح.');
  } catch {
    showToast('كود التقدم غير صالح؛ تأكد من لصق الكود كاملاً دون نقص.');
  }
}

function renderResetCodeBox() {
  const display = document.getElementById('resetVerificationCodeDisplay');
  if (display) display.textContent = currentResetCode;
}

function confirmResetWithCode() {
  const input = document.getElementById('resetVerificationInput');
  const errEl = document.getElementById('resetErrorMsg');
  const typed = (input.value || '').trim().toUpperCase();

  if (typed !== currentResetCode) {
    errEl.textContent = `الرمز غير مطابق. اكتب الرمز (${currentResetCode}) تماماً للتأكيد.`;
    errEl.classList.remove('hidden');
    return;
  }

  errEl.classList.add('hidden');
  stopListeningAudio();
  clearInterval(runnerTimerInterval);
  document.getElementById('quizRunnerModal').classList.add('hidden');

  try { localStorage.removeItem(STORAGE_KEY); } catch {}
  memoryFallbackState = null;

  const fresh = getDefaultState();
  fresh.appearance = { ...state.appearance };
  state = fresh;
  forceAuthGateScreen = false;
  saveState();

  currentResetCode = generateVerificationCode();
  input.value = '';
  activeNav = 'dashboard';
  expandedLessonId = null;

  applyAppearance();
  renderUserAvatars();
  syncScreens();
  showToast('تم مسح جميع البيانات وإعادة ضبط المنصة.');
}

document.addEventListener('DOMContentLoaded', async () => {
  document.getElementById('onboardingForm').addEventListener('submit', e => {
    e.preventDefault();
    const name = document.getElementById('userNameInput').value.trim();
    const examDate = document.getElementById('examDateInput').value;
    const plan = document.getElementById('onboardingPlanInput').value || state.profile.plan || 'month';
    if (!name || !examDate) {
      showToast('يرجى إدخال الاسم وموعد الاختبار.');
      return;
    }
    state.profile.name = name;
    state.profile.examDate = examDate;
    state.profile.plan = plan;
    state.onboarded = true;
    forceAuthGateScreen = false;
    saveState();
    renderUserAvatars();
    syncScreens();
    showToast(`أهلاً بك ${name}، تم تجهيز خطتك.`);
  });

  document.getElementById('profilePageForm')?.addEventListener('submit', e => {
    e.preventDefault();
    const name = document.getElementById('profileNameInput').value.trim();
    const examDate = document.getElementById('profileExamDateInput').value;
    const plan = document.getElementById('profilePlanSelect').value || 'month';
    if (!name || !examDate) {
      showToast('يرجى تعبئة الاسم وموعد الاختبار.');
      return;
    }
    state.profile.name = name;
    state.profile.examDate = examDate;
    state.profile.plan = plan;
    saveState();
    renderAllViews();
    showToast('تم حفظ التعديلات الشخصية.');
  });

  document.getElementById('settingsProfileForm').addEventListener('submit', e => {
    e.preventDefault();
    const name = document.getElementById('settingsNameInput').value.trim();
    const examDate = document.getElementById('settingsDateInput').value;
    const plan = document.getElementById('settingsPlanSelect').value || 'month';
    if (!name || !examDate) {
      showToast('يرجى تعبئة الاسم وموعد الاختبار.');
      return;
    }
    state.profile.name = name;
    state.profile.examDate = examDate;
    state.profile.plan = plan;
    saveState();
    renderAllViews();
    showToast('تم حفظ البيانات وتحديث الخطة.');
  });

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => navigateTo(btn.getAttribute('data-nav')));
  });

  document.getElementById('mobileMenuBtn').addEventListener('click', openSidebar);
  document.getElementById('closeSidebarBtn').addEventListener('click', closeSidebar);
  document.getElementById('sidebarBackdrop').addEventListener('click', closeSidebar);

  applyAppearance();
  renderUserAvatars();
  syncScreens();
  await initAuthAndCloudSync();
  renderUserAvatars();
});
// ================= إظهار وتفعيل دائرة الصورة الشخصية في كل مكان =================
function setupInteractiveAvatarUI() {
  // 1) تحويل مربع الحرف H العلوي إلى دائرة قابلة للضغط تفتح قائمة تغيير/حذف الصورة
  const profileTopAvatar = document.querySelector('#view-profile [data-user-avatar-fallback]')?.parentElement;
  if (profileTopAvatar && !profileTopAvatar.dataset.avatarInteractive) {
    profileTopAvatar.dataset.avatarInteractive = '1';
    profileTopAvatar.classList.remove('rounded-2xl');
    profileTopAvatar.classList.add('rounded-full', 'relative', 'cursor-pointer', 'group');
    profileTopAvatar.style.width = '72px';
    profileTopAvatar.style.height = '72px';
    profileTopAvatar.title = 'اضغط لتغيير أو حذف الصورة';

    // أيقونة كاميرا صغيرة على طرف الدائرة
    const badge = document.createElement('span');
    badge.innerHTML = '📷';
    badge.style.cssText =
      'position:absolute; bottom:-2px; left:-2px; width:24px; height:24px; border-radius:9999px; ' +
      'background:var(--accent); color:#fff; font-size:11px; display:flex; align-items:center; ' +
      'justify-content:center; border:2px solid var(--bg-surface); pointer-events:none;';
    profileTopAvatar.appendChild(badge);

    // قائمة منبثقة صغيرة (تغيير / حذف)
    const menu = document.createElement('div');
    menu.id = 'avatarActionMenu';
    menu.className = 'hidden surface-card rounded-xl p-1.5 shadow-xl space-y-1';
    menu.style.cssText = 'position:absolute; top:78px; right:0; z-index:50; min-width:150px;';
    menu.innerHTML = `
      <button type="button" onclick="triggerAvatarFilePicker()" class="w-full text-right px-3 py-2 rounded-lg text-xs font-semibold hover:opacity-80 cursor-pointer elevated-box">
        تغيير الصورة
      </button>
      <button type="button" onclick="resetCustomAvatar()" class="w-full text-right px-3 py-2 rounded-lg text-xs font-semibold text-rose-500 hover:bg-rose-500/10 cursor-pointer">
        حذف الصورة
      </button>
    `;
    profileTopAvatar.style.overflow = 'visible';
    const imgEl = profileTopAvatar.querySelector('[data-user-avatar-img]');
    if (imgEl) imgEl.classList.add('rounded-full');
    profileTopAvatar.appendChild(menu);

    profileTopAvatar.addEventListener('click', (e) => {
      if (e.target.closest('#avatarActionMenu')) return;
      menu.classList.toggle('hidden');
    });

    document.addEventListener('click', (e) => {
      if (!profileTopAvatar.contains(e.target)) {
        menu.classList.add('hidden');
      }
    });
  }

  // 2) التأكد من وجود دائرة المعاينة وأزرار الرفع تحت "تغيير الصورة الشخصية"
  const profileView = document.getElementById('view-profile');
  if (!profileView) return;

  let fileInput = document.getElementById('profileAvatarUpload');
  if (!fileInput) {
    fileInput = document.createElement('input');
    fileInput.id = 'profileAvatarUpload';
    fileInput.type = 'file';
    fileInput.accept = 'image/*';
    fileInput.className = 'hidden';
    fileInput.addEventListener('change', handleAvatarFileUpload);
    profileView.appendChild(fileInput);
  }

  // البحث عن سطر "تغيير الصورة الشخصية" وإضافة الدائرة والأزرار تحته مباشرة إذا كانت مختفية
  const labels = Array.from(profileView.querySelectorAll('label, div, p, span'));
  const targetLabel = labels.find(el => el.children.length === 0 && el.textContent.trim() === 'تغيير الصورة الشخصية');
  if (targetLabel && !document.getElementById('injectedAvatarControls')) {
    const controls = document.createElement('div');
    controls.id = 'injectedAvatarControls';
    controls.className = 'flex flex-wrap items-center gap-4 pt-2';
    controls.innerHTML = `
      <div onclick="triggerAvatarFilePicker()" title="اضغط لاختيار صورة" class="w-16 h-16 rounded-full subtle-box flex items-center justify-center overflow-hidden shrink-0 border cursor-pointer" style="border-color: var(--accent-border);">
        <img data-user-avatar-img class="w-full h-full object-cover hidden" alt="الصورة الشخصية" />
        <span data-user-avatar-fallback class="text-xl font-bold" style="color: var(--accent-text);">H</span>
      </div>
      <div class="flex flex-wrap items-center gap-2.5">
        <button type="button" onclick="triggerAvatarFilePicker()" class="accent-btn px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer">
          تغيير الصورة
        </button>
        <button type="button" onclick="resetCustomAvatar()" class="elevated-box px-4 py-2 rounded-xl text-xs font-semibold text-rose-500 cursor-pointer">
          حذف الصورة
        </button>
      </div>
    `;
    targetLabel.insertAdjacentElement('afterend', controls);
  }
}

// تشغيل الإعداد عند تحميل الصفحة وبعد كل تحديث للشاشات
document.addEventListener('DOMContentLoaded', () => {
  setTimeout(() => {
    setupInteractiveAvatarUI();
    if (typeof renderUserAvatars === 'function') renderUserAvatars();
  }, 50);
});
