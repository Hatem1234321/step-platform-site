// ================= إعدادات Supabase والمصادقة =================
const SUPABASE_URL = 'https://tucbszsepxqcfpmhymnw.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_5JWAuDLjBkpvsefbZxeR7A_8UqpsYeV';

const LOCAL_PROGRESS_KEY = 'step_platform_local_progress';
const STORAGE_KEY = 'step_study_platform_v2';
const USER_STORAGE_PREFIX = 'step_study_platform_user_';
const DEFAULT_ACCENT_COLOR = '#4347b6';

const SAFE_PLAN_LABELS = {
  quick: 'خطة مستعجلة (تأسيس سريع)',
  week: 'خطة 7 أيام',
  '15days': 'خطة 15 يوم',
  month: 'خطة 30 يوم'
};

let sbClient = null;
let currentUser = null;
let isSyncingFromCloud = false;
let cloudSyncTimer = null;
let hasPendingCloudWrite = false;
let guestEnteredSetup = false;
let forceAuthGateScreen = false;
let authMode = 'login'; // 'login' | 'signup'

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

function getPlanDisplayName(planKey) {
  if (typeof PLAN_LABELS !== 'undefined' && PLAN_LABELS && PLAN_LABELS[planKey]) {
    return PLAN_LABELS[planKey];
  }
  return SAFE_PLAN_LABELS[planKey] || SAFE_PLAN_LABELS.month;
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

function translateAuthError(err, mode = 'login') {
  const raw = String(err?.message || err || '').toLowerCase();

  if (raw.includes('invalid login credentials') || raw.includes('invalid_credentials')) {
    return 'بيانات الدخول غير صحيحة؛ تأكد من البريد الإلكتروني وكلمة المرور أو أنشئ حساباً جديداً.';
  }
  if (raw.includes('email not confirmed')) {
    return 'الحساب يحتاج لتأكيد البريد؛ عطّل خيار Confirm sign up من إعدادات Emails في Supabase للدخول المباشر.';
  }
  if (raw.includes('user already registered') || raw.includes('already exists')) {
    return 'هذا البريد الإلكتروني مسجل مسبقاً؛ جرّب تسجيل الدخول بدلاً من إنشاء حساب جديد.';
  }
  if (raw.includes('password should be at least') || raw.includes('weak_password')) {
    return 'كلمة المرور ضعيفة أو قصيرة؛ استخدم 6 أحرف أو أرقام على الأقل.';
  }
  if (raw.includes('new password should be different')) {
    return 'كلمة المرور الجديدة يجب أن تختلف عن كلمة المرور الحالية.';
  }
  if (raw.includes('unable to validate email address') || raw.includes('invalid email')) {
    return 'صيغة البريد الإلكتروني غير صحيحة؛ اكتب بريداً مثل name@example.com.';
  }
  if (raw.includes('rate limit') || raw.includes('too many requests')) {
    return 'محاولات كثيرة خلال وقت قصير؛ انتظر قليلاً ثم أعد المحاولة.';
  }
  if (raw.includes('network') || raw.includes('fetch')) {
    return 'تعذر الاتصال بالخادم؛ تحقق من اتصالك بالإنترنت.';
  }

  return mode === 'signup'
    ? 'تعذر إنشاء الحساب؛ تحقق من صحة البيانات وأعد المحاولة.'
    : 'تعذر تسجيل الدخول؛ تحقق من البريد الإلكتروني وكلمة المرور.';
}

function ensurePasswordHintAndErrorUi() {
  const form = document.getElementById('emailAuthForm');
  const passEl = document.getElementById('authPasswordInput');
  if (!form || !passEl) return;

  if (!document.getElementById('authPasswordRequirementHint')) {
    const hint = document.createElement('p');
    hint.id = 'authPasswordRequirementHint';
    hint.className = 'text-[11px] mt-1.5 leading-relaxed';
    hint.style.color = 'var(--text-muted)';
    hint.textContent = 'شروط كلمة المرور: 6 أحرف أو أرقام على الأقل (يُفضّل مزيج من أحرف وأرقام).';
    passEl.insertAdjacentElement('afterend', hint);
  }

  if (!document.getElementById('authInlineErrorBox')) {
    const errBox = document.createElement('div');
    errBox.id = 'authInlineErrorBox';
    errBox.className = 'hidden rounded-xl px-3.5 py-2.5 text-xs font-semibold border border-rose-500/40 bg-rose-500/15 text-rose-200';
    form.appendChild(errBox);
  }
}

function setAuthInlineError(msg) {
  ensurePasswordHintAndErrorUi();
  const errBox = document.getElementById('authInlineErrorBox');
  if (!errBox) return;
  if (!msg) {
    errBox.textContent = '';
    errBox.classList.add('hidden');
  } else {
    errBox.textContent = msg;
    errBox.classList.remove('hidden');
  }
}

function sanitizeCustomPlanObject(rawPlan, fallbackPlan) {
  const base = fallbackPlan || {
    active: false,
    title: 'خطتي المخصصة',
    days: 14,
    curriculumPerDay: ['grammar', 'reading', 'listening'],
    dailyTasks: {},
    daySelections: {}
  };
  const parsed = rawPlan && typeof rawPlan === 'object' ? rawPlan : {};
  const daysNum = Math.max(1, Math.min(90, parseInt(parsed.days, 10) || parseInt(base.days, 10) || 14));

  return {
    active: Boolean(parsed.active),
    title: String(parsed.title || base.title || 'خطتي المخصصة').trim() || 'خطتي المخصصة',
    days: daysNum,
    curriculumPerDay: Array.isArray(parsed.curriculumPerDay) && parsed.curriculumPerDay.length
      ? parsed.curriculumPerDay
      : (Array.isArray(base.curriculumPerDay) && base.curriculumPerDay.length ? base.curriculumPerDay : ['grammar', 'reading', 'listening']),
    dailyTasks: parsed.dailyTasks && typeof parsed.dailyTasks === 'object'
      ? parsed.dailyTasks
      : {},
    daySelections: parsed.daySelections && typeof parsed.daySelections === 'object'
      ? parsed.daySelections
      : {}
  };
}

function sanitizeStateObject(rawState) {
  const def = getDefaultState();
  const parsed = rawState && typeof rawState === 'object' ? rawState : {};
  const mergedAppearance = { ...def.appearance, ...(parsed.appearance || {}) };

  const rawAccent = String(mergedAppearance.accent || '').trim();
  const isValidHex = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(rawAccent);
  mergedAppearance.accent = isValidHex ? rawAccent : DEFAULT_ACCENT_COLOR;

  const mergedCustomPlan = sanitizeCustomPlanObject(parsed.customPlan, def.customPlan);
  const rawSavedPlans = Array.isArray(parsed.savedCustomPlans) ? parsed.savedCustomPlans : [];
  const normalizedSavedPlans = rawSavedPlans
    .filter(p => p && typeof p === 'object')
    .map((p, idx) => ({
      id: String(p.id || `archived-plan-${idx + 1}`),
      savedAt: p.savedAt || '',
      plan: sanitizeCustomPlanObject(p.plan || p, def.customPlan)
    }));

  const mergedProfile = { ...def.profile, ...(parsed.profile || {}) };
  if (!mergedProfile.examDate) {
    mergedProfile.examDate = def.profile.examDate;
  }

  return {
    ...def,
    ...parsed,
    onboarded: Boolean(parsed.onboarded),
    profile: mergedProfile,
    appearance: mergedAppearance,
    customPlan: mergedCustomPlan,
    savedCustomPlans: normalizedSavedPlans,
    completedLessons: Array.isArray(parsed.completedLessons) ? parsed.completedLessons : [],
    completedQuizzes: Array.isArray(parsed.completedQuizzes) ? parsed.completedQuizzes : [],
    listenedLessons: Array.isArray(parsed.listenedLessons) ? parsed.listenedLessons : [],
    completedHassaniModels: Array.isArray(parsed.completedHassaniModels) ? parsed.completedHassaniModels : [],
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
      lastThemeKey = '';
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
          (state.completedHassaniModels?.length || 0) ||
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
        lastThemeKey = '';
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
        lastThemeKey = '';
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

  setAuthInlineError('');
  forceAuthGateScreen = false;
  const { error } = await sbClient.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: window.location.href.split('#')[0].split('?')[0]
    }
  });

  if (error) {
    console.error('فشل تسجيل الدخول عبر Google:', error.message);
    const msg = translateAuthError(error, 'login');
    setAuthInlineError(msg);
    showToast(msg);
  }
}

function setEmailAuthMode(mode) {
  authMode = mode === 'signup' ? 'signup' : 'login';
  ensurePasswordHintAndErrorUi();
  setAuthInlineError('');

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
  ensurePasswordHintAndErrorUi();
  setAuthInlineError('');

  if (!sbClient) {
    const msg = 'مكتبة Supabase غير متاحة حالياً.';
    setAuthInlineError(msg);
    showToast(msg);
    return;
  }

  const emailEl = document.getElementById('authEmailInput');
  const passEl = document.getElementById('authPasswordInput');
  const submitBtn = document.getElementById('emailAuthSubmitBtn');

  const email = (emailEl ? emailEl.value : '').trim().toLowerCase();
  const password = passEl ? passEl.value : '';

  if (!email) {
    const msg = 'اكتب البريد الإلكتروني أولاً.';
    setAuthInlineError(msg);
    emailEl?.focus();
    return;
  }

  if (!password || password.length < 6) {
    const msg = 'كلمة المرور يجب أن تكون 6 أحرف أو أرقام على الأقل.';
    setAuthInlineError(msg);
    passEl?.focus();
    return;
  }

  if (submitBtn) submitBtn.disabled = true;
  forceAuthGateScreen = false;

  try {
    if (authMode === 'signup') {
      const { data, error } = await sbClient.auth.signUp({ email, password });

      if (error) {
        const msg = translateAuthError(error, 'signup');
        setAuthInlineError(msg);
        showToast(msg);
        return;
      }

      if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        const msg = 'هذا البريد مسجل مسبقاً؛ انتقل إلى تسجيل الدخول.';
        setAuthInlineError(msg);
        setEmailAuthMode('login');
        return;
      }

      let activeSession = data?.session || null;
      if (!activeSession) {
        const signInRes = await sbClient.auth.signInWithPassword({ email, password });
        if (signInRes?.error) {
          const msg = translateAuthError(signInRes.error, 'login');
          setAuthInlineError(msg);
          showToast(msg);
          return;
        }
        activeSession = signInRes?.data?.session || null;
      }

      if (activeSession?.user) {
        currentUser = activeSession.user;
        guestEnteredSetup = true;
        updateAuthUI(currentUser);
        await applyCloudProgressToPlatform(currentUser);
        showToast('تم إنشاء الحساب وتسجيل الدخول بنجاح.');
        return;
      }

      setAuthInlineError('تم إنشاء الحساب؛ عطّل Confirm sign up في Supabase إذا لم يدخل تلقائياً.');
      setEmailAuthMode('login');
    } else {
      const { data, error } = await sbClient.auth.signInWithPassword({ email, password });

      if (error) {
        const msg = translateAuthError(error, 'login');
        setAuthInlineError(msg);
        showToast(msg);
        return;
      }

      if (data?.session?.user) {
        currentUser = data.session.user;
        guestEnteredSetup = true;
        updateAuthUI(currentUser);
        await applyCloudProgressToPlatform(currentUser);
        showToast('تم تسجيل الدخول بنجاح.');
      } else {
        const msg = 'تعذر إنشاء جلسة الدخول؛ تحقق من إعدادات الحساب في Supabase.';
        setAuthInlineError(msg);
        showToast(msg);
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
  currentUser = null;
  guestEnteredSetup = false;

  if (sbClient) {
    try {
      await sbClient.auth.signOut({ scope: 'local' });
    } catch {}
  }

  try {
    Object.keys(localStorage).forEach((key) => {
      if (key.startsWith('sb-') && key.includes('-auth-token')) {
        localStorage.removeItem(key);
      }
    });
  } catch {}

  state = getDefaultState();
  state.onboarded = false;
  state.profile.name = '';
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

  setAuthInlineError('');
  updateAuthUI(null);
  resetScrollToTop();
  showToast('تم تسجيل الخروج؛ يمكنك تسجيل الدخول الآن.');
}

async function changeUserPassword(newPassword, confirmPassword) {
  if (!sbClient || !currentUser) {
    showToast('يجب تسجيل الدخول بحساب متصل لتغيير كلمة المرور.');
    return false;
  }

  const cleanPass = String(newPassword || '');
  const cleanConfirm = String(confirmPassword || '');

  if (cleanPass.length < 6) {
    showToast('كلمة المرور الجديدة يجب أن تكون 6 أحرف أو أرقام على الأقل.');
    return false;
  }

  if (cleanPass !== cleanConfirm) {
    showToast('تأكيد كلمة المرور غير مطابق لكلمة المرور الجديدة.');
    return false;
  }

  const { error } = await sbClient.auth.updateUser({ password: cleanPass });
  if (error) {
    showToast(translateAuthError(error, 'login'));
    return false;
  }

  showToast('تم تغيير كلمة المرور بنجاح.');
  return true;
}

function ensureChangePasswordUi() {
  const settingsView = document.getElementById('view-settings');
  if (!settingsView) return;

  let card = document.getElementById('changePasswordCard');
  if (!card) {
    card = document.createElement('div');
    card.id = 'changePasswordCard';
    card.className = 'surface-card rounded-2xl p-6 space-y-4';
    card.innerHTML = `
      <div class="space-y-1">
        <h3 class="text-base sm:text-lg font-bold">تغيير كلمة المرور</h3>
        <p class="text-xs" style="color: var(--text-muted);">
          تحديث كلمة المرور لحسابك الحالي في Supabase (6 أحرف أو أرقام على الأقل).
        </p>
      </div>

      <form id="changePasswordForm" class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <input
          type="password"
          id="newPasswordInput"
          placeholder="كلمة المرور الجديدة"
          class="subtle-box rounded-xl px-4 py-2.5 text-xs sm:text-sm outline-none"
        />
        <input
          type="password"
          id="confirmNewPasswordInput"
          placeholder="تأكيد كلمة المرور الجديدة"
          class="subtle-box rounded-xl px-4 py-2.5 text-xs sm:text-sm outline-none"
        />
        <div class="sm:col-span-2 flex justify-end">
          <button
            type="submit"
            id="changePasswordSubmitBtn"
            class="accent-btn px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer"
          >
            حفظ كلمة المرور الجديدة
          </button>
        </div>
      </form>
    `;

    settingsView.appendChild(card);

    const form = card.querySelector('#changePasswordForm');
    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const newPassEl = document.getElementById('newPasswordInput');
      const confirmEl = document.getElementById('confirmNewPasswordInput');
      const btn = document.getElementById('changePasswordSubmitBtn');

      if (btn) btn.disabled = true;
      try {
        const ok = await changeUserPassword(newPassEl?.value, confirmEl?.value);
        if (ok) {
          if (newPassEl) newPassEl.value = '';
          if (confirmEl) confirmEl.value = '';
        }
      } finally {
        if (btn) btn.disabled = false;
      }
    });
  }

  card.classList.toggle('hidden', !currentUser);
}

function setOnboardingStep(stepName) {
  const authGate = document.getElementById('authGateStep');
  const profileSetup = document.getElementById('profileSetupStep');
  if (!authGate || !profileSetup) return;

  if (stepName === 'auth' || forceAuthGateScreen) {
    authGate.classList.remove('hidden');
    profileSetup.classList.add('hidden');
    ensurePasswordHintAndErrorUi();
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

function selectOnboardingPlan(planKey) {
  const validPlan = ['month', '15days', 'week', 'quick'].includes(planKey) ? planKey : 'month';
  state.profile.plan = validPlan;
  applyPlanToUnitsAndSections(validPlan);

  const hiddenInp = document.getElementById('onboardingPlanInput');
  if (hiddenInp) hiddenInp.value = validPlan;

  document.querySelectorAll('.ob-plan-btn').forEach(btn => {
    const isSel = btn.dataset.plan === validPlan;
    btn.classList.toggle('selected-plan', isSel);
    btn.classList.toggle('accent-btn', isSel);
    btn.classList.toggle('subtle-box', !isSel);
  });
}

function importProgressFromInput(inputId) {
  const inp = document.getElementById(inputId);
  const raw = (inp?.value || '').trim();
  if (!raw) {
    showToast('الصق كود التقدم أولاً.');
    return;
  }

  try {
    let parsed = null;
    if (raw.startsWith('PLAN-')) {
      const planData = parseShareablePlanCode(raw);
      if (planData) {
        if (planData.planKey && SAFE_PLAN_LABELS[planData.planKey]) {
          state.profile.plan = planData.planKey;
        }
        state.customPlan = {
          ...(state.customPlan || getDefaultState().customPlan),
          active: planData.active,
          title: planData.title,
          days: planData.days,
          curriculumPerDay: planData.curriculumPerDay,
          dailyTasks: planData.dailyTasks,
          daySelections: planData.daySelections
        };
        state.onboarded = true;
        saveState();
        syncScreens();
        navigateTo('dashboard');
        showToast('تم استيراد الخطة بنجاح.');
        return;
      }
    }

    const clean = raw.startsWith('STEP-') ? raw.slice(5) : raw;
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    parsed = JSON.parse(new TextDecoder().decode(bytes));

    if (!parsed || typeof parsed !== 'object') {
      showToast('كود التقدم غير صالح.');
      return;
    }

    state = sanitizeStateObject(parsed);
    state.onboarded = true;
    forceAuthGateScreen = false;
    guestEnteredSetup = true;
    saveState();
    applyAppearance();
    syncScreens();
    navigateTo('dashboard');
    showToast('تم استيراد التقدم بنجاح.');
  } catch {
    showToast('تعذر قراءة الكود؛ تأكد من نسخه كاملاً.');
  }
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
  ensureChangePasswordUi();

  if (!state.onboarded) {
    setOnboardingStep(forceAuthGateScreen ? 'auth' : (user || guestEnteredSetup ? 'profile' : 'auth'));
  }
}

async function initAuthAndCloudSync() {
  ensurePasswordHintAndErrorUi();
  document.getElementById('google-login-btn')?.addEventListener('click', signInWithGoogle);
  document.getElementById('logout-btn')?.addEventListener('click', signOutUser);
  document.getElementById('emailAuthForm')?.addEventListener('submit', handleEmailPasswordSubmit);
  document.getElementById('authPasswordInput')?.addEventListener('input', () => setAuthInlineError(''));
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

/* =====================================================================
   منطق المنصة والتخزين المحلي والاختبار المستقل وبنك الأخطاء
===================================================================== */
let memoryFallbackState = null;

function getDefaultState() {
  const now = new Date();
  const future = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 25);
  const y = future.getFullYear();
  const m = String(future.getMonth() + 1).padStart(2, '0');
  const d = String(future.getDate()).padStart(2, '0');
  const defaultExam = `${y}-${m}-${d}`;

  return {
    onboarded: false,
    profile: { name: '', examDate: defaultExam, plan: 'month', avatar: '' },
    appearance: { mode: 'dark', accent: DEFAULT_ACCENT_COLOR },
    customPlan: {
      active: false,
      title: 'خطتي المخصصة',
      days: 14,
      curriculumPerDay: ['grammar', 'reading', 'listening'],
      dailyTasks: {},
      daySelections: {}
    },
    savedCustomPlans: [],
    completedLessons: [],
    completedQuizzes: [],
    listenedLessons: [],
    completedHassaniModels: [],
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
   تحديث تاريخ الاختبار والمؤقت والخطط والواجهة بشكل فوري وموحد
===================================================================== */
function syncAllExamDateInputs(dateStr) {
  ['examDateInput', 'profileExamDateInput', 'settingsDateInput'].forEach(id => {
    const el = document.getElementById(id);
    if (el && document.activeElement !== el && dateStr) {
      el.value = dateStr;
    }
  });
}

function refreshExamCountdownAndWidgets(dateStr) {
  const cleanDate = dateStr || state.profile?.examDate || '';
  const days = calcDaysRemaining(cleanDate);

  const numEl = document.getElementById('daysRemainingNum');
  const lblEl = document.getElementById('daysRemainingLabel');
  const mobBadge = document.getElementById('mobileDaysBadge');
  const examCaption = document.getElementById('examDateCaption');
  const sidebarDate = document.getElementById('sidebarExamDate');
  const topCountdownEl = document.getElementById('topbarExamCountdown') || document.getElementById('examCountdownBadge');

  let badgeText = 'غير محدد';
  if (!cleanDate) {
    if (numEl) numEl.textContent = '—';
    if (lblEl) lblEl.textContent = 'حدد تاريخ الاختبار';
    if (mobBadge) mobBadge.textContent = 'حدد موعد الاختبار';
    badgeText = 'حدد موعد الاختبار';
  } else if (days > 0) {
    if (numEl) numEl.textContent = days;
    if (lblEl) lblEl.textContent = days === 1 ? 'يوم متبقٍ' : 'أيام متبقية';
    if (mobBadge) mobBadge.textContent = `باقي ${days} ${days === 1 ? 'يوم' : 'أيام'}`;
    badgeText = `باقي ${days} ${days === 1 ? 'يوم' : 'أيام'}`;
  } else if (days === 0) {
    if (numEl) numEl.textContent = 'اليوم';
    if (lblEl) lblEl.textContent = 'موعد الاختبار';
    if (mobBadge) mobBadge.textContent = 'الاختبار اليوم';
    badgeText = 'الاختبار اليوم';
  } else {
    const passed = Math.abs(days);
    if (numEl) numEl.textContent = passed;
    if (lblEl) lblEl.textContent = passed === 1 ? 'يوم مضى على التاريخ المحدد' : 'أيام مضت على التاريخ المحدد';
    if (mobBadge) mobBadge.textContent = `مضى ${passed} ${passed === 1 ? 'يوم' : 'أيام'}`;
    badgeText = `مضى ${passed} ${passed === 1 ? 'يوم' : 'أيام'}`;
  }

  if (topCountdownEl) {
    topCountdownEl.textContent = badgeText;
  }
  if (examCaption) {
    examCaption.textContent = `تاريخ الاختبار: ${cleanDate || 'غير محدد'}`;
  }
  if (sidebarDate) {
    sidebarDate.textContent = cleanDate || 'غير محدد';
  }

  document.querySelectorAll('[data-exam-date-display]').forEach(el => {
    el.textContent = cleanDate || 'غير محدد';
  });
  document.querySelectorAll('[data-exam-days-display]').forEach(el => {
    el.textContent = cleanDate ? String(Math.max(0, days)) : '—';
  });
}

function applyExamDateChange(newDateStr, options = {}) {
  const cleanDate = String(newDateStr || '').trim();
  if (!cleanDate) return false;

  state.profile = {
    ...(state.profile || {}),
    examDate: cleanDate
  };

  if (options.planKey) {
    state.profile.plan = options.planKey;
    applyPlanToUnitsAndSections(options.planKey);
  }
  if (typeof options.name === 'string' && options.name.trim()) {
    state.profile.name = options.name.trim();
  }

  saveState();
  syncAllExamDateInputs(cleanDate);
  refreshExamCountdownAndWidgets(cleanDate);

  if (options.rerenderAll !== false) {
    renderAll();
  } else {
    renderDashboard();
    if (activeNav === 'plans' && typeof renderPlansSection === 'function') {
      renderPlansSection();
    } else if (activeNav === 'plan' && typeof renderPlanSection === 'function') {
      renderPlanSection();
    } else if (activeNav === 'profile' && typeof renderProfileSection === 'function') {
      renderProfileSection();
    }
  }

  return true;
}

/* =====================================================================
   الثيم: ألوان مبنية من اللون المختار (#4347b6 افتراضياً) + دعم الأبيض والأسود
===================================================================== */
function isDarkThemeActive() {
  return state.appearance.mode !== 'light';
}

function hexToRgb(hex) {
  const clean = String(hex || DEFAULT_ACCENT_COLOR).replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return { r: 67, g: 71, b: 182 };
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
  const rawHex = String(state.appearance.accent || DEFAULT_ACCENT_COLOR).trim();
  const hsl = hexToHsl(rawHex);
  const h = Math.round(hsl.h);
  const isNeutral = hsl.s < 8;

  if (isNeutral) {
    if (dark) {
      return {
        dark: true,
        h: 0,
        sat: 0,
        accent: '#e2e8f0',
        accentHover: '#f8fafc',
        text: '#f1f5f9',
        onAccent: '#090d16',
        textSecondary: '#cbd5e1',
        textMuted: '#94a3b8',
        border: 'rgba(148, 163, 184, 0.22)',
        bgSolid: '#090b0f',
        pageGlow:
          'radial-gradient(900px 520px at 85% -10%, rgba(255, 255, 255, 0.08), transparent 62%), ' +
          'linear-gradient(180deg, #111318 0%, #090b0f 100%)',
        sidebarBg: '#0c0e13',
        cardBg: '#13161d',
        subtleBg: '#191d26',
        priBg: '#e2e8f0',
        priHover: '#ffffff',
        secBg: 'rgba(255, 255, 255, 0.06)',
        secHover: 'rgba(255, 255, 255, 0.12)',
        secText: '#f1f5f9',
        soft: 'rgba(255, 255, 255, 0.10)',
        softBorder: 'rgba(255, 255, 255, 0.28)'
      };
    }

    return {
      dark: false,
      h: 0,
      sat: 0,
      accent: '#18181b',
      accentHover: '#27272a',
      text: '#18181b',
      onAccent: '#ffffff',
      textSecondary: '#3f3f46',
      textMuted: '#71717a',
      border: 'rgba(24, 24, 27, 0.16)',
      bgSolid: '#f4f4f5',
      pageGlow:
        'radial-gradient(900px 520px at 85% -10%, rgba(24, 24, 27, 0.08), transparent 62%), ' +
        'linear-gradient(180deg, #fafafa 0%, #f4f4f5 100%)',
      sidebarBg: '#ffffff',
      cardBg: '#ffffff',
      subtleBg: '#f4f4f5',
      priBg: '#18181b',
      priHover: '#27272a',
      secBg: 'rgba(24, 24, 27, 0.05)',
      secHover: 'rgba(24, 24, 27, 0.10)',
      secText: '#18181b',
      soft: 'rgba(24, 24, 27, 0.08)',
      softBorder: 'rgba(24, 24, 27, 0.25)'
    };
  }

  const sat = Math.max(45, Math.min(hsl.s, 92));
  const pickedL = Math.max(32, Math.min(hsl.l, 62));

  if (dark) {
    return {
      dark: true,
      h,
      sat,
      accent: hslToHex(h, sat, pickedL),
      accentHover: hslToHex(h, sat, Math.min(pickedL + 7, 70)),
      text: hslToHex(h, Math.min(sat + 10, 95), 76),
      onAccent: '#ffffff',
      textSecondary: hslToHex(h, 22, 82),
      textMuted: hslToHex(h, 16, 64),
      border: hsla(h, Math.min(sat, 55), 48, 0.28),
      bgSolid: hsla(h, Math.min(sat, 48), 7),
      pageGlow:
        'radial-gradient(960px 560px at 85% -10%, ' + hsla(h, sat, 45, 0.42) + ', transparent 64%), ' +
        'radial-gradient(760px 520px at 0% 10%, ' + hsla(h, sat, 36, 0.26) + ', transparent 62%), ' +
        'linear-gradient(180deg, ' + hsla(h, Math.min(sat, 45), 11) + ' 0%, ' + hsla(h, Math.min(sat, 45), 6) + ' 100%)',
      sidebarBg: hsla(h, Math.min(sat, 44), 8),
      cardBg: hsla(h, Math.min(sat, 36), 11),
      subtleBg: hsla(h, Math.min(sat, 34), 15),
      priBg: hslToHex(h, sat, pickedL),
      priHover: hslToHex(h, sat, Math.min(pickedL + 7, 70)),
      secBg: hsla(h, sat, 55, 0.11),
      secHover: hsla(h, sat, 55, 0.19),
      secText: hslToHex(h, 45, 92),
      soft: hsla(h, sat, 52, 0.22),
      softBorder: hsla(h, sat, 62, 0.45)
    };
  }

  return {
    dark: false,
    h,
    sat,
    accent: hslToHex(h, sat, Math.min(pickedL, 48)),
    accentHover: hslToHex(h, sat, Math.max(pickedL - 6, 28)),
    text: hslToHex(h, sat, 32),
    onAccent: '#ffffff',
    textSecondary: hslToHex(h, 24, 26),
    textMuted: hslToHex(h, 16, 44),
    border: hsla(h, Math.min(sat, 50), 42, 0.24),
    bgSolid: hsla(h, Math.min(sat, 45), 96),
    pageGlow:
      'radial-gradient(960px 560px at 85% -10%, ' + hsla(h, sat, 76, 0.65) + ', transparent 64%), ' +
      'radial-gradient(760px 520px at 0% 10%, ' + hsla(h, sat, 82, 0.55) + ', transparent 62%), ' +
      'linear-gradient(180deg, ' + hsla(h, Math.min(sat, 45), 98) + ' 0%, ' + hsla(h, Math.min(sat, 38), 94) + ' 100%)',
    sidebarBg: hsla(h, Math.min(sat, 40), 99),
    cardBg: '#ffffff',
    subtleBg: hsla(h, Math.min(sat, 42), 95),
    priBg: hslToHex(h, sat, Math.min(pickedL, 48)),
    priHover: hslToHex(h, sat, Math.max(pickedL - 6, 28)),
    secBg: hsla(h, sat, 45, 0.08),
    secHover: hsla(h, sat, 45, 0.15),
    secText: hslToHex(h, Math.min(sat, 55), 24),
    soft: hsla(h, sat, 48, 0.14),
    softBorder: hsla(h, sat, 45, 0.38)
  };
}

function injectThemeStyles() {
  if (document.getElementById('platformThemeStyles')) return;
  const style = document.createElement('style');
  style.id = 'platformThemeStyles';
  style.textContent = `
    @keyframes softSectionFadeIn {
      from {
        opacity: 0;
        transform: translateY(4px);
      }
      to {
        opacity: 1;
        transform: translateY(0);
      }
    }

    .soft-section-fade {
      animation: softSectionFadeIn 0.2s ease-out both;
    }

    html, body { background-color: var(--bg-solid, #080d17) !important; background-image: none !important; max-width: 100%; overflow-x: hidden; }
    body::before {
      content: ''; position: fixed; inset: 0; z-index: 0;
      pointer-events: none; background: var(--page-glow);
    }
    #mainApp, #onboardingScreen { position: relative; z-index: 1; background: transparent !important; max-width: 100%; overflow-x: hidden; }

    header, #mobileHeader {
      position: relative;
      z-index: 40;
    }

    #openSidebarBtn, #mobileMenuBtn, [data-open-sidebar] {
      position: relative;
      z-index: 50;
      pointer-events: auto !important;
      touch-action: manipulation;
    }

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
      overflow-x: hidden !important;
    }
    @media (max-width: 1023px) {
      #sidebar, aside {
        position: fixed !important;
        top: 0;
        bottom: 0;
        right: 0;
        z-index: 9999 !important;
        transition: transform 0.25s ease;
      }
      #sidebarBackdrop {
        position: fixed !important;
        inset: 0;
        z-index: 9998 !important;
      }
    }
    #sidebar nav {
      display: flex !important;
      flex-direction: column !important;
      gap: 6px !important;
      width: 100% !important;
      max-width: 100% !important;
      overflow-x: hidden !important;
    }
    #sidebar .nav-btn {
      width: 100% !important;
      max-width: 100% !important;
      min-width: 0 !important;
      overflow: hidden !important;
      white-space: nowrap !important;
      flex-wrap: nowrap !important;
      box-sizing: border-box !important;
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
      color: var(--on-accent, #ffffff) !important;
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

    #sidebar button:not(.nav-btn),
    #closeSidebarBtn {
      position: relative;
      z-index: 10001 !important;
      pointer-events: auto !important;
      touch-action: manipulation;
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

    .accordion-drawer {
      display: grid;
      grid-template-rows: 0fr;
      transition: grid-template-rows 0.25s ease;
    }
    .accordion-drawer.is-open {
      grid-template-rows: 1fr;
    }
    .accordion-inner {
      overflow: hidden;
    }
    .chevron-icon {
      transition: transform 0.2s ease;
    }
    .chevron-icon.is-open-chevron {
      transform: rotate(180deg);
    }

    .accent-btn:active:not(:disabled) { transform: scale(.98); }
    button:focus-visible, a:focus-visible { outline: 2px solid var(--accent-text); outline-offset: 2px; }
  `;
  document.head.appendChild(style);
}

function triggerSoftFade(el) {
  if (!el) return;
  el.classList.remove('soft-section-fade');
  void el.offsetWidth;
  el.classList.add('soft-section-fade');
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
  root.setProperty('--accent-soft', p.soft);
  root.setProperty('--accent-border', p.softBorder);
  root.setProperty('--on-accent', p.onAccent);
  root.setProperty('--text-secondary', p.textSecondary);
  root.setProperty('--text-muted', p.textMuted);
  root.setProperty('--border-color', p.border);

  let dynamicOverride = document.getElementById('dynamicAccentOverrideStyle');
  if (!dynamicOverride) {
    dynamicOverride = document.createElement('style');
    dynamicOverride.id = 'dynamicAccentOverrideStyle';
    document.head.appendChild(dynamicOverride);
  }
  dynamicOverride.textContent = `
    .accent-btn {
      background-color: ${p.priBg} !important;
      color: ${p.onAccent} !important;
    }
    .accent-btn:hover:not(:disabled) {
      background-color: ${p.priHover} !important;
    }
    .accent-badge {
      background-color: ${p.soft} !important;
      color: ${p.text} !important;
      border: 1px solid ${p.softBorder} !important;
    }
  `;

  lastThemeKey = '';
  applySectionFade();
  renderSettingsUI();
  if (activeNav === 'hassani' && typeof window.renderHassaniModelsSection === 'function') {
    window.renderHassaniModelsSection(false);
  }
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
  if (!hex || typeof hex !== 'string') return;
  const clean = hex.trim();
  if (!/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(clean)) return;

  state.appearance.accent = clean;
  lastThemeKey = '';
  saveState();
  applyAppearance();
}

function resetAccentColorToDefault() {
  state.appearance.accent = DEFAULT_ACCENT_COLOR;
  lastThemeKey = '';
  saveState();
  applyAppearance();
  showToast('تمت إعادة اللون الافتراضي للمنصة.');
}

/* =====================================================================
   بنية البيانات المركزية: النماذج + مصادر القنوات + المحاكاة + الإحصائيات
===================================================================== */
const CENTRAL_MODELS_BANK = {
  grammar: [],
  reading: [],
  listening: []
};

function registerCentralModelItem(item) {
  if (!item || !item.section) return;
  const sec = item.section;
  if (!CENTRAL_MODELS_BANK[sec]) CENTRAL_MODELS_BANK[sec] = [];
  if (!CENTRAL_MODELS_BANK[sec].some(existing => existing.id === item.id)) {
    CENTRAL_MODELS_BANK[sec].push({
      ...item,
      source: item.source || 'تجميعات ستيب الحساني',
      isFrequent: Boolean(item.isFrequent)
    });
  }
}

function getAllCentralQuestions(sectionFilter = null) {
  const sections = sectionFilter ? [sectionFilter] : ['grammar', 'reading', 'listening'];
  const collected = [];

  sections.forEach(sec => {
    const models = CENTRAL_MODELS_BANK[sec] || [];
    models.forEach(model => {
      const qs = Array.isArray(model.questions) ? model.questions : [];
      qs.forEach(q => {
        collected.push({
          ...q,
          section: q.section || sec,
          modelId: model.id,
          modelTitle: model.title,
          source: q.source || model.source || 'مصدر النموذج',
          isFrequent: Boolean(q.isFrequent ?? model.isFrequent)
        });
      });
    });
  });

  return collected;
}

function pickRandomSample(pool, count) {
  const copy = [...pool];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, Math.max(0, count));
}

function generateBalancedMockQuestions(totalCount = 20, frequentRatio = 0.4, sectionFilter = null) {
  const allQs = getAllCentralQuestions(sectionFilter);
  if (!allQs.length) return [];

  const frequentPool = allQs.filter(q => q.isFrequent);
  const regularPool = allQs.filter(q => !q.isFrequent);

  const targetFrequent = Math.round(totalCount * frequentRatio);
  const targetRegular = Math.max(0, totalCount - targetFrequent);

  let chosen = [
    ...pickRandomSample(frequentPool, targetFrequent),
    ...pickRandomSample(regularPool, targetRegular)
  ];

  if (chosen.length < totalCount) {
    const usedIds = new Set(chosen.map(item => item.id));
    const leftovers = allQs.filter(item => !usedIds.has(item.id));
    chosen = [...chosen, ...pickRandomSample(leftovers, totalCount - chosen.length)];
  }

  return pickRandomSample(chosen, chosen.length);
}

function buildPublicStatsSummary(records = []) {
  return records.map(rec => ({
    displayName: rec.displayName || 'متدرب',
    plan: rec.plan || 'month',
    completedLessonsCount: Number(rec.completedLessonsCount) || 0,
    completedQuizzesCount: Number(rec.completedQuizzesCount) || 0,
    updatedAt: rec.updatedAt || null
  }));
}

/* =====================================================================
   التنقل والقوائم (الخطط فوق الإعدادات + إظهار اسم نماذج الحساني + فتح مباشر)
===================================================================== */
let isOrderingSidebar = false;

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
    if (el.closest('#closeSidebarBtn, #openSidebarBtn, #mobileMenuBtn, [data-close-sidebar], [data-open-sidebar]')) return;

    const directText = Array.from(el.childNodes)
      .filter(n => n.nodeType === Node.TEXT_NODE)
      .map(n => n.textContent || '')
      .join(' ')
      .trim();

    if (
      el.matches('[data-brand-home], #brandTitle, #appTitle, #topBrandTitle') ||
      directText.includes('منصة ستيب')
    ) {
      const clickable = el.matches('a, button') ? el : (el.closest('a, button') || el);
      if (!clickable.querySelector('#closeSidebarBtn, #openSidebarBtn, #mobileMenuBtn, button')) {
        targets.add(clickable);
      }
    }
  });

  return Array.from(targets);
}

document.addEventListener('click', (e) => {
  const target = e.target;
  if (!(target instanceof Element)) return;

  // 1. زر إغلاق القائمة الجانبية أو الخلفية المعتمة
  if (
    target.closest('#closeSidebarBtn, #sidebarBackdrop, [data-close-sidebar]') ||
    (target.closest('#sidebar') && target.closest('button') && !target.closest('nav') && target.id !== 'logout-btn')
  ) {
    e.preventDefault();
    e.stopPropagation();
    closeSidebar();
    return;
  }

  // 2. زر فتح القائمة في الجوال
  if (target.closest('#openSidebarBtn, #mobileMenuBtn, [data-open-sidebar], button[aria-label*="القائمة"], button[aria-label*="menu" i]')) {
    e.preventDefault();
    e.stopPropagation();
    openSidebar();
    return;
  }

  // 3. الضغط على عنوان "منصة ستيب" للعودة للرئيسية
  const brandMatch = findTopBrandTargets().find(t => t === target || t.contains(target));
  if (brandMatch) {
    e.preventDefault();
    navigateTo('dashboard');
  }
}, true);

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

function syncScreens(options = {}) {
  const shouldScrollTop = options.scrollTop !== false;
  const onboarding = document.getElementById('onboardingScreen');
  const mainApp = document.getElementById('mainApp');
  if (!onboarding || !mainApp) return;

  syncAllExamDateInputs(state.profile?.examDate || '');
  refreshExamCountdownAndWidgets(state.profile?.examDate || '');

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

/* الأيقونات */
const HASSANI_STACK_ICON_SVG = `
  <svg data-hassani-stack-icon="1" class="w-4 h-4 shrink-0" style="color: var(--text-secondary);" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M9.5 5h5l1.2 3.2H8.3L9.5 5z" />
    <path d="M7.2 9.5h9.6l1.3 3.4H5.9l1.3-3.4z" />
    <rect x="4" y="14" width="16" height="5.5" rx="1.6" />
  </svg>
`;

const HASSANI_HEADER_BADGE_ICON_SVG = `
  <span data-hassani-icon="1" class="inline-flex items-center justify-center w-9 h-9 rounded-xl shrink-0 accent-badge">
    <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9.5 5h5l1.2 3.2H8.3L9.5 5z" />
      <path d="M7.2 9.5h9.6l1.3 3.4H5.9l1.3-3.4z" />
      <rect x="4" y="14" width="16" height="5.5" rx="1.6" />
    </svg>
  </span>
`;

const CALENDAR_PLAN_ICON_SVG = `
  <svg data-plans-icon="1" class="w-4 h-4 shrink-0" style="color: var(--text-secondary);" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
    <path stroke-linecap="round" stroke-linejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
  </svg>
`;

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

const PDF_ACTION_ICON_SVG = `
  <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
    <path stroke-linecap="round" stroke-linejoin="round" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
  </svg>
`;

const QUIZ_ACTION_ICON_SVG = `
  <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
    <path stroke-linecap="round" stroke-linejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
  </svg>
`;

const FULL_MODELS_ICON_SVG = `
  <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
    <path stroke-linecap="round" stroke-linejoin="round" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
  </svg>
`;

const FREQUENT_STAR_ICON_SVG = `
  <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
    <path stroke-linecap="round" stroke-linejoin="round" d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z" />
  </svg>
`;

function getNavIconHtmlForKey(key) {
  if (key === 'plans') return CALENDAR_PLAN_ICON_SVG;
  if (key === 'hassani') return HASSANI_STACK_ICON_SVG;
  if (key === 'mocks') return MOCK_SECTION_ICON_SVG;
  if (key === 'links') return LINK_SECTION_ICON_SVG;
  return '';
}

function getViewsParentContainer() {
  const dash = document.getElementById('view-dashboard');
  return dash ? dash.parentElement : null;
}

function ensureExtraViewsExist() {
  const parent = getViewsParentContainer();
  if (!parent) return;

  if (!document.getElementById('view-plans')) {
    const plansSection = document.createElement('section');
    plansSection.id = 'view-plans';
    plansSection.className = 'hidden space-y-6';
    parent.appendChild(plansSection);
  }

  if (!document.getElementById('view-hassani')) {
    const hassaniSection = document.createElement('section');
    hassaniSection.id = 'view-hassani';
    hassaniSection.className = 'hidden space-y-6';
    parent.appendChild(hassaniSection);
  }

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
          <p class="text-xs sm:text-sm" style="color: var(--text-muted);">مجموعات وقنوات مفيدة لاختبار ستيب.</p>
        </div>
      </div>
      <div id="importantLinksGrid" class="grid grid-cols-1 md:grid-cols-2 gap-4"></div>
    `;
    parent.appendChild(linksSection);
  }
}

function repairSidebarOnce() {
  if (isOrderingSidebar) return;
  const sidebar = document.getElementById('sidebar') || document.querySelector('aside');
  if (sidebar) {
    sidebar.style.overflowX = 'hidden';
    sidebar.style.maxWidth = '17rem';
  }

  const nav = document.querySelector('#sidebar nav') || document.querySelector('aside nav') || document.querySelector('.nav-btn')?.parentElement;
  if (!nav) return;

  isOrderingSidebar = true;
  try {
    nav.style.display = 'flex';
    nav.style.flexDirection = 'column';
    nav.style.gap = '6px';
    nav.style.width = '100%';
    nav.style.maxWidth = '100%';
    nav.style.overflowX = 'hidden';

    const requiredItems = [
      { key: 'dashboard', label: 'الرئيسية' },
      { key: 'plan', label: 'الخطة والوحدات' },
      { key: 'hassani', label: 'نماذج الحساني' },
      { key: 'mocks', label: 'اختبارات محاكية' },
      { key: 'links', label: 'روابط تهمك' },
      { key: 'mistakes', label: 'بنك الأخطاء' },
      { key: 'profile', label: 'الصفحة الشخصية' },
      { key: 'plans', label: 'الخطط' },
      { key: 'settings', label: 'الإعدادات' }
    ];

    const allBtns = Array.from(nav.querySelectorAll('.nav-btn'));
    const keptByKey = new Map();

    allBtns.forEach(btn => {
      const rawText = (btn.textContent || '').replace(/\s+/g, ' ').trim();
      let key = btn.dataset.nav;

      if (!key) {
        if (rawText.includes('الرئيسية')) key = 'dashboard';
        else if (rawText.includes('الخطة والوحدات')) key = 'plan';
        else if (rawText === 'الخطط') key = 'plans';
        else if (rawText.includes('الحساني')) key = 'hassani';
        else if (rawText.includes('محاكية')) key = 'mocks';
        else if (rawText.includes('روابط')) key = 'links';
        else if (rawText.includes('الأخطاء')) key = 'mistakes';
        else if (rawText.includes('الشخصية')) key = 'profile';
        else if (rawText.includes('الإعدادات')) key = 'settings';
      }

      if (!key || keptByKey.has(key)) {
        btn.remove();
        return;
      }

      btn.dataset.nav = key;
      keptByKey.set(key, btn);
    });

    const sampleClass =
      keptByKey.get('dashboard')?.className.replace('nav-item-active', '').trim() ||
      'nav-btn w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-sm text-right cursor-pointer transition';

    const orderedElements = [];

    requiredItems.forEach(item => {
      let btn = keptByKey.get(item.key);
      const iconHtml = getNavIconHtmlForKey(item.key);

      if (!btn || item.key === 'hassani' || item.key === 'plans') {
        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.dataset.nav = item.key;
        }
        btn.className = sampleClass;
        btn.innerHTML = `
          <span class="inline-flex items-center justify-center shrink-0">${iconHtml}</span>
          <span class="truncate min-w-0">${item.label}</span>
        `;
      } else {
        if (iconHtml) {
          const hasIcon = btn.querySelector('[data-plans-icon], [data-hassani-stack-icon], [data-mocks-icon], [data-links-icon]');
          if (!hasIcon) {
            const iconSpan = document.createElement('span');
            iconSpan.className = 'inline-flex items-center justify-center shrink-0';
            iconSpan.innerHTML = iconHtml;
            btn.prepend(iconSpan);
          }
        }
      }

      btn.classList.remove('flex-wrap', 'w-max', 'w-fit', 'inline-flex');
      btn.classList.add('w-full', 'min-w-0', 'max-w-full', 'overflow-hidden', 'shrink-0');
      btn.style.width = '100%';
      btn.style.maxWidth = '100%';
      btn.style.minWidth = '0';
      btn.style.whiteSpace = 'nowrap';
      btn.style.overflow = 'hidden';

      btn.onclick = (e) => {
        e.preventDefault();
        navigateTo(item.key);
      };

      orderedElements.push(btn);
    });

    nav.replaceChildren(...orderedElements);
  } finally {
    isOrderingSidebar = false;
  }
}

function ensureExtraNavButtonsExist() {
  repairSidebarOnce();
}

function orderSidebarCleanly() {
  repairSidebarOnce();
}

function positionLinksAboveSettings() {
  repairSidebarOnce();
}

function navigateTo(view) {
  ensureExtraViewsExist();
  ensureExtraNavButtonsExist();
  bindTopTitleToDashboard();
  activeNav = view;

  const allViews = ['dashboard', 'plan', 'plans', 'mistakes', 'mocks', 'links', 'profile', 'settings', 'hassani'];
  allViews.forEach(v => {
    const el = document.getElementById(`view-${v}`);
    if (el) {
      const isTarget = v === view;
      el.classList.toggle('hidden', !isTarget);
      el.style.display = isTarget ? '' : 'none';
      if (isTarget) {
        el.scrollTop = 0;
        triggerSoftFade(el);
      }
    }
  });

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.classList.toggle('nav-item-active', btn.dataset.nav === view);
  });

  closeSidebar();
  mountCleanFooterInsideContentArea();

  if (view === 'dashboard') renderDashboard();
  else if (view === 'plan') renderPlanSection();
  else if (view === 'plans') renderPlansSection();
  else if (view === 'mistakes') renderMistakesSection();
  else if (view === 'mocks') renderMocksSection();
  else if (view === 'links') renderLinksSection();
  else if (view === 'profile') renderProfileSection();
  else if (view === 'settings') renderSettingsUI();
  else if (view === 'hassani' && typeof window.renderHassaniModelsSection === 'function') {
    window.renderHassaniModelsSection(true);
  }

  syncAllUserAvatarsEverywhere();
  applySectionFade();
  resetScrollToTop();
}

function openSidebar() {
  orderSidebarCleanly();
  stabilizeSidebarSurface();

  const sb = document.getElementById('sidebar') || document.querySelector('aside');
  const bd = document.getElementById('sidebarBackdrop');

  if (bd) {
    bd.classList.remove('hidden');
    bd.style.display = 'block';
    bd.style.zIndex = '9998';
  }
  if (sb) {
    sb.classList.remove('translate-x-full', 'hidden');
    sb.style.transform = 'translateX(0)';
    sb.style.zIndex = '9999';
  }
  applySectionFade();
}

function closeSidebar() {
  const sb = document.getElementById('sidebar') || document.querySelector('aside');
  const bd = document.getElementById('sidebarBackdrop');

  if (sb) {
    sb.classList.add('translate-x-full');
    sb.style.removeProperty('transform');
  }
  if (bd) {
    bd.classList.add('hidden');
    bd.style.display = 'none';
  }
}

/* =====================================================================
   تذييل واحد نظيف في نهاية الصفحة + حقوق النماذج والشروحات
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

      <div class="subtle-box rounded-xl px-4 py-3 text-xs font-semibold leading-relaxed space-y-1" style="color: var(--text-secondary);">
        <div>حقوق النماذج محفوظة لقناة تجميعات ستيب الحساني</div>
        <div>وحقوق الشروحات محفوظة لقناة اختبار ستيب بدون تعقيد</div>
      </div>
    </div>
  `;

  applySectionFade();
}

/* =====================================================================
   لون أخضر أخف وعصري لإنجاز الدرس + زر تحديد كمكتمل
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
   نافذة تأكيد الإنجاز لمن لم يحل الكويز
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
   نافذة تقرير الكويز بعد الانتهاء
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
  const parts = String(dateStr).split('-').map(Number);
  if (parts.length !== 3 || parts.some(n => Number.isNaN(n))) return 0;
  const [y, m, d] = parts;
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const targetUtc = Date.UTC(y, m - 1, d);
  return Math.round((targetUtc - todayUtc) / (1000 * 60 * 60 * 24));
}

function calcOverallProgress() {
  const all = getCoreCurriculumLessons();
  const total = all.length * 2;
  if (!total) return 0;
  const done = state.completedLessons.length + state.completedQuizzes.length;
  return Math.min(100, Math.round((done / total) * 100));
}

/* =====================================================================
   قسم الخطط
===================================================================== */
const CURRICULUM_TRACK_OPTIONS = [
  { key: 'grammar', label: 'القرامر', desc: 'قواعد اللغة الإنجليزية والأسئلة المتكررة' },
  { key: 'reading', label: 'الريدنق', desc: 'استراتيجيات القراءة والقطع والتجميعات' },
  { key: 'listening', label: 'الاستماع', desc: 'فهم المقاطع الصوتية وتمييز التفاصيل' },
  { key: 'quick', label: 'التأسيس المستعجل', desc: 'مراجعة سريعة للأساسيات المهمة' },
  { key: 'hassani', label: 'نماذج الحساني', desc: 'تدريب على النماذج والأكثر تكراراً' }
];

let selectedCustomPlanDay = 1;
let generatedPlanShareCode = '';
let plansSectionDelegationBound = false;

function hasMeaningfulCustomPlanContent(planObj) {
  if (!planObj || typeof planObj !== 'object') return false;
  const hasTasks = Object.values(planObj.dailyTasks || {}).some(arr => Array.isArray(arr) && arr.length > 0);
  const hasSelections = Object.values(planObj.daySelections || {}).some(sel => {
    if (!sel || typeof sel !== 'object') return false;
    return (Array.isArray(sel.lessonIds) && sel.lessonIds.length > 0) ||
      (Array.isArray(sel.modelIds) && sel.modelIds.length > 0);
  });
  const hasCustomTitle = Boolean(String(planObj.title || '').trim() && String(planObj.title || '').trim() !== 'خطتي المخصصة');
  return Boolean(planObj.active || hasTasks || hasSelections || hasCustomTitle);
}

function createFreshCustomPlan(nextIndex) {
  return {
    active: true,
    title: `خطتي المخصصة ${nextIndex}`,
    days: 14,
    curriculumPerDay: ['grammar', 'reading', 'listening'],
    dailyTasks: {},
    daySelections: {}
  };
}

function startBrandNewCustomPlan() {
  const def = getDefaultState();
  const currentCp = sanitizeCustomPlanObject(state.customPlan, def.customPlan);
  const archived = Array.isArray(state.savedCustomPlans) ? [...state.savedCustomPlans] : [];

  if (hasMeaningfulCustomPlanContent(currentCp)) {
    const snapshot = JSON.parse(JSON.stringify(currentCp));
    snapshot.active = false;
    archived.unshift({
      id: `plan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      savedAt: new Date().toLocaleDateString('ar-SA'),
      plan: snapshot
    });
  }

  const nextPlanNum = archived.length + 1;
  state.savedCustomPlans = archived;
  state.customPlan = createFreshCustomPlan(nextPlanNum);
  selectedCustomPlanDay = 1;
  generatedPlanShareCode = buildShareablePlanCode();
  saveState();
  renderPlansSection();
  renderDashboard();
  showToast('تم حفظ خطتك السابقة في قسم الخطط وبدء خطة جديدة قابلة للتعديل.');
}

function loadArchivedCustomPlan(archiveId) {
  const archived = Array.isArray(state.savedCustomPlans) ? [...state.savedCustomPlans] : [];
  const targetIdx = archived.findIndex(item => item && item.id === archiveId);
  if (targetIdx === -1) {
    showToast('تعذر العثور على الخطة المحفوظة.');
    return;
  }

  const def = getDefaultState();
  const currentCp = sanitizeCustomPlanObject(state.customPlan, def.customPlan);
  const pickedEntry = archived[targetIdx];
  const pickedPlan = sanitizeCustomPlanObject(pickedEntry.plan, def.customPlan);

  archived.splice(targetIdx, 1);
  if (hasMeaningfulCustomPlanContent(currentCp)) {
    const currentSnapshot = JSON.parse(JSON.stringify(currentCp));
    currentSnapshot.active = false;
    archived.unshift({
      id: `plan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      savedAt: new Date().toLocaleDateString('ar-SA'),
      plan: currentSnapshot
    });
  }

  pickedPlan.active = true;
  state.savedCustomPlans = archived;
  state.customPlan = pickedPlan;
  selectedCustomPlanDay = 1;
  generatedPlanShareCode = buildShareablePlanCode();
  saveState();
  renderPlansSection();
  renderDashboard();
  showToast(`تم فتح الخطة "${pickedPlan.title}" للتعديل.`);
}

function removeArchivedCustomPlan(archiveId) {
  const archived = Array.isArray(state.savedCustomPlans) ? state.savedCustomPlans : [];
  state.savedCustomPlans = archived.filter(item => item && item.id !== archiveId);
  saveState();
  renderPlansSection();
  showToast('تمت إزالة الخطة المحفوظة من القائمة.');
}

function getAllCurriculumLessonsCatalog() {
  const units = typeof getSafeUnits === 'function'
    ? getSafeUnits()
    : (typeof UNITS_BY_SECTION !== 'undefined' ? UNITS_BY_SECTION : { quick: [], grammar: [], reading: [], listening: [] });

  const quickList = typeof getQuickFoundationLessons === 'function'
    ? getQuickFoundationLessons()
    : (Array.isArray(units.quick) ? units.quick : (typeof QUICK_FOUNDATION_UNITS !== 'undefined' ? QUICK_FOUNDATION_UNITS : []));

  const buckets = [
    { sec: 'quick', label: 'تأسيس مستعجل', items: quickList || [] },
    { sec: 'grammar', label: 'القرامر', items: units.grammar || [] },
    { sec: 'reading', label: 'الريدنق', items: units.reading || [] },
    { sec: 'listening', label: 'الاستماع', items: units.listening || [] }
  ];

  const seen = new Set();
  const catalog = [];

  buckets.forEach(b => {
    (b.items || []).forEach(u => {
      if (!u || !u.id || seen.has(u.id)) return;
      seen.add(u.id);
      catalog.push({
        id: u.id,
        section: u.section || b.sec,
        sectionLabel: u.sectionLabel || b.label,
        title: u.title || u.id,
        duration: u.duration || ''
      });
    });
  });

  return catalog;
}

function getAllHassaniModelsCatalog() {
  if (window.HASSANI_MODELS_DATA && typeof window.HASSANI_MODELS_DATA === 'object') {
    const src = window.HASSANI_MODELS_DATA;
    const combined = [
      ...(src.frequent || []),
      ...(src.grammar || []),
      ...(src.reading || []),
      ...(src.listening || [])
    ];
    if (combined.length) {
      return combined.map(m => ({
        id: m.id,
        number: m.number || 0,
        title: m.title || m.id,
        sectionLabel: m.sectionLabel || 'نموذج الحساني'
      }));
    }
  }

  const fallback = [];
  const secs = [
    { key: 'grammar', label: 'القرامر', prefix: 'قرامر الحساني' },
    { key: 'reading', label: 'الريدنق', prefix: 'ريدنق الحساني' },
    { key: 'listening', label: 'الاستماع', prefix: 'استماع الحساني' }
  ];

  [
    { id: 'hassani-frequent-grammar-1', num: 1, title: 'الأكثر تكراراً #1 (القرامر)', secLabel: 'الأكثر تكراراً • القرامر' },
    { id: 'hassani-frequent-grammar-2', num: 2, title: 'الأكثر تكراراً #2 (القرامر)', secLabel: 'الأكثر تكراراً • القرامر' },
    { id: 'hassani-frequent-reading-1', num: 1, title: 'الأكثر تكراراً #1 (الريدنق)', secLabel: 'الأكثر تكراراً • الريدنق' },
    { id: 'hassani-frequent-reading-2', num: 2, title: 'الأكثر تكراراً #2 (الريدنق)', secLabel: 'الأكثر تكراراً • الريدنق' },
    { id: 'hassani-frequent-listening-1', num: 1, title: 'الأكثر تكراراً #1 (الاستماع)', secLabel: 'الأكثر تكراراً • الاستماع' },
    { id: 'hassani-frequent-listening-2', num: 2, title: 'الأكثر تكراراً #2 (الاستماع)', secLabel: 'الأكثر تكراراً • الاستماع' }
  ].forEach(f => fallback.push({ id: f.id, number: f.num, title: f.title, sectionLabel: f.secLabel }));

  secs.forEach(s => {
    for (let i = 1; i <= 30; i++) {
      const padded = String(i).padStart(2, '0');
      fallback.push({
        id: `hassani-${s.key}-${i}`,
        number: i,
        title: `${s.prefix} — نموذج ${padded}`,
        sectionLabel: s.label
      });
    }
  });

  return fallback;
}

function getDayPlanSelections(dayNum) {
  const key = String(dayNum);
  const cp = state.customPlan || getDefaultState().customPlan;
  const rawByDay = cp.daySelections && typeof cp.daySelections === 'object' ? cp.daySelections : {};
  const entry = rawByDay[key] && typeof rawByDay[key] === 'object' ? rawByDay[key] : {};

  return {
    lessonIds: Array.isArray(entry.lessonIds) ? [...entry.lessonIds] : [],
    modelIds: Array.isArray(entry.modelIds) ? [...entry.modelIds] : [],
    completedLessonIds: Array.isArray(entry.completedLessonIds) ? [...entry.completedLessonIds] : [],
    completedModelIds: Array.isArray(entry.completedModelIds) ? [...entry.completedModelIds] : []
  };
}

function getOtherDaysForPlanItem(kind, itemId, currentDay) {
  const field = kind === 'lesson' ? 'lessonIds' : 'modelIds';
  const selections = state.customPlan?.daySelections || {};
  return Object.entries(selections)
    .filter(([day, value]) => Number(day) !== Number(currentDay) && Array.isArray(value?.[field]) && value[field].includes(itemId))
    .map(([day]) => Number(day))
    .sort((a, b) => a - b);
}

function setPlanItemOnDay(kind, itemId, targetDay, moveFromDays = []) {
  const field = kind === 'lesson' ? 'lessonIds' : 'modelIds';
  const doneField = kind === 'lesson' ? 'completedLessonIds' : 'completedModelIds';
  const selections = { ...(state.customPlan?.daySelections || {}) };
  moveFromDays.forEach(day => {
    const key = String(day);
    const entry = { ...(selections[key] || {}) };
    entry[field] = (entry[field] || []).filter(id => id !== itemId);
    entry[doneField] = (entry[doneField] || []).filter(id => id !== itemId);
    selections[key] = entry;
  });
  const targetKey = String(targetDay);
  const target = { ...(selections[targetKey] || {}) };
  target[field] = Array.from(new Set([...(target[field] || []), itemId]));
  selections[targetKey] = target;
  state.customPlan = { ...state.customPlan, active: true, daySelections: selections };
  generatedPlanShareCode = buildShareablePlanCode();
  saveState();
  renderPlansSection();
  renderDashboard();
}

function showPlanItemDuplicateDialog(kind, itemId, targetDay, existingDays) {
  const label = kind === 'lesson' ? 'الدرس' : 'النموذج';
  document.getElementById('planItemDuplicateDialog')?.remove();
  const dialog = document.createElement('div');
  dialog.id = 'planItemDuplicateDialog';
  dialog.className = 'fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.innerHTML = `<div class="surface-card w-full max-w-md rounded-2xl p-5 sm:p-6 space-y-4 shadow-2xl">
    <div class="space-y-2"><span class="accent-badge inline-block text-xs font-bold px-2.5 py-1 rounded-full">${label} محدد مسبقاً</span>
    <h3 class="text-lg font-bold">تم اختيار هذا ${label} في ${existingDays.map(d => `اليوم ${d}`).join('، ')}</h3>
    <p class="text-sm leading-relaxed" style="color:var(--text-secondary)">هل تريد إضافته أيضاً لليوم ${targetDay} أو نقله من يومه السابق؟</p></div>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2"><button type="button" data-duplicate-action="add" class="accent-btn px-3 py-3 rounded-xl text-xs sm:text-sm font-bold">إضافته مرة أخرى</button>
    <button type="button" data-duplicate-action="move" class="subtle-box px-3 py-3 rounded-xl text-xs sm:text-sm font-bold">نقله إلى هذا اليوم</button></div>
    <button type="button" data-duplicate-action="cancel" class="w-full elevated-box px-3 py-2.5 rounded-xl text-xs font-semibold">إلغاء</button></div>`;
  document.body.appendChild(dialog);
  dialog.addEventListener('click', event => {
    if (event.target === dialog) { dialog.remove(); return; }
    const action = event.target.closest('[data-duplicate-action]')?.getAttribute('data-duplicate-action');
    if (!action) return;
    dialog.remove();
    if (action === 'add') setPlanItemOnDay(kind, itemId, targetDay);
    if (action === 'move') setPlanItemOnDay(kind, itemId, targetDay, existingDays);
  });
}

function handlePlanItemSelection(kind, itemId, targetDay) {
  const current = getDayPlanSelections(targetDay);
  const field = kind === 'lesson' ? 'lessonIds' : 'modelIds';
  if (current[field].includes(itemId)) {
    if (kind === 'lesson') toggleLessonInDayPlan(targetDay, itemId);
    else toggleModelInDayPlan(targetDay, itemId);
    return;
  }
  const elsewhere = getOtherDaysForPlanItem(kind, itemId, targetDay);
  if (elsewhere.length) showPlanItemDuplicateDialog(kind, itemId, targetDay, elsewhere);
  else setPlanItemOnDay(kind, itemId, targetDay);
}

function updateDayPlanSelections(dayNum, mutatorFn) {
  const key = String(dayNum);
  const cp = state.customPlan || getDefaultState().customPlan;
  const allSelections = { ...(cp.daySelections && typeof cp.daySelections === 'object' ? cp.daySelections : {}) };
  const current = getDayPlanSelections(dayNum);
  const next = mutatorFn(current) || current;

  allSelections[key] = {
    lessonIds: Array.from(new Set(next.lessonIds || [])),
    modelIds: Array.from(new Set(next.modelIds || [])),
    completedLessonIds: Array.from(new Set(next.completedLessonIds || [])),
    completedModelIds: Array.from(new Set(next.completedModelIds || []))
  };

  state.customPlan = {
    ...cp,
    active: true,
    daySelections: allSelections
  };
  generatedPlanShareCode = buildShareablePlanCode();
  saveState();
}

let dayLessonFilterSection = 'all';
let dayLessonSearchText = '';
let dayModelSearchText = '';

function applyPresetStudyPlan(presetKey) {
  const validPreset = ['week', '15days', 'month'].includes(presetKey) ? presetKey : 'month';
  const presetDaysMap = { week: 7, '15days': 15, month: 30 };

  state.profile.plan = validPreset;
  state.customPlan = {
    ...(state.customPlan || getDefaultState().customPlan),
    active: false,
    days: presetDaysMap[validPreset]
  };
  applyPlanToUnitsAndSections(validPreset);
  generatedPlanShareCode = buildShareablePlanCode();
  saveState();
  renderPlansSection();
  renderDashboard();
  showToast(`تم اعتماد ${getPlanDisplayName(validPreset)} وتحديث الصفحة الرئيسية.`);
}

function toggleCurriculumTrackForCustomPlan(trackKey) {
  const cp = state.customPlan || getDefaultState().customPlan;
  const current = Array.isArray(cp.curriculumPerDay) ? [...cp.curriculumPerDay] : ['grammar', 'reading'];
  const exists = current.includes(trackKey);
  const next = exists ? current.filter(k => k !== trackKey) : [...current, trackKey];

  state.customPlan = {
    ...cp,
    active: true,
    curriculumPerDay: next.length ? next : ['grammar']
  };
  generatedPlanShareCode = buildShareablePlanCode();
  saveState();
  renderPlansSection();
  renderDashboard();
}

function saveCustomPlanSettings() {
  const titleEl = document.getElementById('customPlanTitleInput');
  const daysEl = document.getElementById('customPlanDaysInput');
  const title = (titleEl?.value || '').trim() || 'خطتي المخصصة';
  const rawDays = parseInt(daysEl?.value, 10);
  const days = Number.isNaN(rawDays)
    ? Math.max(1, Math.min(90, parseInt(state.customPlan?.days, 10) || 14))
    : Math.max(1, Math.min(90, rawDays));

  const cp = state.customPlan || getDefaultState().customPlan;
  const tracks = Array.isArray(cp.curriculumPerDay) && cp.curriculumPerDay.length
    ? cp.curriculumPerDay
    : ['grammar', 'reading'];

  state.customPlan = {
    ...cp,
    active: true,
    title,
    days,
    curriculumPerDay: tracks
  };
  if (selectedCustomPlanDay > days) selectedCustomPlanDay = 1;
  generatedPlanShareCode = buildShareablePlanCode();
  saveState();
  renderPlansSection();
  renderDashboard();
  showToast(`تم اعتماد "${title}" وتحديث الصفحة الرئيسية.`);
}

function addCustomTaskToDay(dayNum) {
  const input = document.getElementById('newCustomDayTaskInput');
  const text = (input?.value || '').trim();
  if (!text) {
    showToast('اكتب المهمة أولاً.');
    return;
  }

  const cp = state.customPlan || getDefaultState().customPlan;
  const key = String(dayNum);
  const currentTasks = Array.isArray(cp.dailyTasks?.[key]) ? [...cp.dailyTasks[key]] : [];
  currentTasks.push({
    id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    text,
    done: false
  });

  state.customPlan = {
    ...cp,
    active: true,
    dailyTasks: {
      ...(cp.dailyTasks || {}),
      [key]: currentTasks
    }
  };
  generatedPlanShareCode = buildShareablePlanCode();
  saveState();
  if (input) input.value = '';
  renderPlansSection();
  renderDashboard();
}

function toggleCustomTaskDone(dayNum, taskId) {
  const cp = state.customPlan || getDefaultState().customPlan;
  const key = String(dayNum);
  const currentTasks = Array.isArray(cp.dailyTasks?.[key]) ? [...cp.dailyTasks[key]] : [];
  const nextTasks = currentTasks.map(t => (t.id === taskId ? { ...t, done: !t.done } : t));

  state.customPlan = {
    ...cp,
    active: true,
    dailyTasks: {
      ...(cp.dailyTasks || {}),
      [key]: nextTasks
    }
  };
  generatedPlanShareCode = buildShareablePlanCode();
  saveState();
  renderPlansSection();
  renderDashboard();
}

function deleteCustomTask(dayNum, taskId) {
  const cp = state.customPlan || getDefaultState().customPlan;
  const key = String(dayNum);
  const currentTasks = Array.isArray(cp.dailyTasks?.[key]) ? [...cp.dailyTasks[key]] : [];
  const nextTasks = currentTasks.filter(t => t.id !== taskId);

  state.customPlan = {
    ...cp,
    active: true,
    dailyTasks: {
      ...(cp.dailyTasks || {}),
      [key]: nextTasks
    }
  };
  generatedPlanShareCode = buildShareablePlanCode();
  saveState();
  renderPlansSection();
  renderDashboard();
}

function generateAndShowPlanCode() {
  generatedPlanShareCode = buildShareablePlanCode();
  const box = document.getElementById('planShareCodeBox');
  if (box) {
    box.value = generatedPlanShareCode;
    box.focus();
    box.select();
  }
  showToast('تم توليد كود الخطة.');
}

function copyPlanShareCode() {
  const box = document.getElementById('planShareCodeBox');
  const code = (box?.value || '').trim() || buildShareablePlanCode();
  generatedPlanShareCode = code;
  if (box) box.value = code;

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(code).then(() => {
      showToast('تم نسخ كود الخطة.');
    }).catch(() => {
      box?.select();
      document.execCommand('copy');
      showToast('تم نسخ كود الخطة.');
    });
  } else if (box) {
    box.select();
    document.execCommand('copy');
    showToast('تم نسخ كود الخطة.');
  }
}

function importPlanFromCodeInput() {
  const input = document.getElementById('importPlanCodeInput');
  const raw = (input?.value || '').trim();
  if (!raw) {
    showToast('الصق كود الخطة أولاً.');
    return;
  }

  try {
    const parsed = parseShareablePlanCode(raw);
    if (!parsed) {
      showToast('كود الخطة غير صالح.');
      return;
    }

    if (parsed.planKey && SAFE_PLAN_LABELS[parsed.planKey]) {
      state.profile.plan = parsed.planKey;
    }

    state.customPlan = {
      ...(state.customPlan || getDefaultState().customPlan),
      active: parsed.active,
      title: parsed.title,
      days: parsed.days,
      curriculumPerDay: parsed.curriculumPerDay,
      dailyTasks: parsed.dailyTasks,
      daySelections: parsed.daySelections
    };
    selectedCustomPlanDay = 1;
    generatedPlanShareCode = buildShareablePlanCode();
    saveState();
    if (input) input.value = '';
    renderPlansSection();
    renderDashboard();
    showToast(`تم اعتماد الخطة "${parsed.title}" وتحديث الصفحة الرئيسية.`);
  } catch (err) {
    showToast('تعذر قراءة كود الخطة؛ تأكد من نسخه كاملاً.');
  }
}

function toggleLessonInDayPlan(dayNum, lessonId) {
  updateDayPlanSelections(dayNum, (sel) => {
    const exists = sel.lessonIds.includes(lessonId);
    const lessonIds = exists
      ? sel.lessonIds.filter(id => id !== lessonId)
      : [...sel.lessonIds, lessonId];
    const completedLessonIds = exists
      ? sel.completedLessonIds.filter(id => id !== lessonId)
      : sel.completedLessonIds;
    return { ...sel, lessonIds, completedLessonIds };
  });
  renderPlansSection();
  renderDashboard();
}

function toggleModelInDayPlan(dayNum, modelId) {
  updateDayPlanSelections(dayNum, (sel) => {
    const exists = sel.modelIds.includes(modelId);
    const modelIds = exists
      ? sel.modelIds.filter(id => id !== modelId)
      : [...sel.modelIds, modelId];
    const completedModelIds = exists
      ? sel.completedModelIds.filter(id => id !== modelId)
      : sel.completedModelIds;
    return { ...sel, modelIds, completedModelIds };
  });
  renderPlansSection();
  renderDashboard();
}

function toggleDaySelectedLessonDone(dayNum, lessonId) {
  updateDayPlanSelections(dayNum, (sel) => {
    const done = sel.completedLessonIds.includes(lessonId);
    return {
      ...sel,
      completedLessonIds: done
        ? sel.completedLessonIds.filter(id => id !== lessonId)
        : [...sel.completedLessonIds, lessonId]
    };
  });
  renderPlansSection();
  renderDashboard();
}

function toggleDaySelectedModelDone(dayNum, modelId) {
  updateDayPlanSelections(dayNum, (sel) => {
    const done = sel.completedModelIds.includes(modelId);
    return {
      ...sel,
      completedModelIds: done
        ? sel.completedModelIds.filter(id => id !== modelId)
        : [...sel.completedModelIds, modelId]
    };
  });
  renderPlansSection();
  renderDashboard();
}

function saveCurrentDayPlanExplicitly(dayNum) {
  const titleEl = document.getElementById('customPlanTitleInput');
  const daysEl = document.getElementById('customPlanDaysInput');
  const title = (titleEl?.value || '').trim() || (state.customPlan?.title || 'خطتي المخصصة');
  const rawDays = parseInt(daysEl?.value, 10);
  const days = Number.isNaN(rawDays)
    ? Math.max(1, Math.min(90, parseInt(state.customPlan?.days, 10) || 14))
    : Math.max(1, Math.min(90, rawDays));

  state.customPlan = {
    ...(state.customPlan || getDefaultState().customPlan),
    active: true,
    title,
    days
  };
  generatedPlanShareCode = buildShareablePlanCode();
  saveState();
  renderPlansSection();
  renderDashboard();
  showToast(`تم حفظ دروس ونماذج اليوم ${dayNum} وتحديث الصفحة الرئيسية.`);
}

function buildShareablePlanCode() {
  const cp = state.customPlan || getDefaultState().customPlan;
  const bundle = {
    stepPlanCode: 2,
    active: Boolean(cp.active),
    planKey: state.profile?.plan || 'month',
    title: cp.title || 'خطتي المخصصة',
    days: Math.max(1, Math.min(90, parseInt(cp.days, 10) || 14)),
    curriculumPerDay: Array.isArray(cp.curriculumPerDay) && cp.curriculumPerDay.length
      ? cp.curriculumPerDay
      : ['grammar', 'reading'],
    dailyTasks: cp.dailyTasks && typeof cp.dailyTasks === 'object' ? cp.dailyTasks : {},
    daySelections: cp.daySelections && typeof cp.daySelections === 'object' ? cp.daySelections : {}
  };

  const jsonStr = JSON.stringify(bundle);
  const bytes = new TextEncoder().encode(jsonStr);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return `PLAN-${btoa(bin)}`;
}

function parseShareablePlanCode(rawCode) {
  const clean = String(rawCode || '').trim();
  if (!clean) return null;
  const withoutPrefix = clean.startsWith('PLAN-') ? clean.slice(5) : clean;
  const bin = atob(withoutPrefix);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  const jsonStr = new TextDecoder().decode(bytes);
  const parsed = JSON.parse(jsonStr);
  if (!parsed || typeof parsed !== 'object') return null;

  const days = Math.max(1, Math.min(90, parseInt(parsed.days, 10) || 14));
  const curriculumPerDay = Array.isArray(parsed.curriculumPerDay) && parsed.curriculumPerDay.length
    ? parsed.curriculumPerDay.filter(k => CURRICULUM_TRACK_OPTIONS.some(o => o.key === k))
    : ['grammar', 'reading'];

  return {
    active: parsed.active !== undefined ? Boolean(parsed.active) : true,
    planKey: parsed.planKey || 'month',
    title: String(parsed.title || 'خطة مستوردة').trim() || 'خطة مستوردة',
    days,
    curriculumPerDay: curriculumPerDay.length ? curriculumPerDay : ['grammar', 'reading'],
    dailyTasks: parsed.dailyTasks && typeof parsed.dailyTasks === 'object' ? parsed.dailyTasks : {},
    daySelections: parsed.daySelections && typeof parsed.daySelections === 'object' ? parsed.daySelections : {}
  };
}

let dayPickerCategory = 'lessons'; // 'lessons' | 'models'
let dayModelGroup = 'frequent'; // 'frequent' | 'basic'
let dayModelSubFilter = 'all'; // 'all' | 'grammar' | 'reading' | 'listening'

function applyCustomDaysValue(newDays, shouldToast = false) {
  const clamped = Math.max(1, Math.min(90, parseInt(newDays, 10) || 14));
  const titleEl = document.getElementById('customPlanTitleInput');
  const title = (titleEl?.value || '').trim() || (state.customPlan?.title || 'خطتي المخصصة');
  const cp = state.customPlan || getDefaultState().customPlan;

  state.customPlan = {
    ...cp,
    active: true,
    title,
    days: clamped
  };

  if (selectedCustomPlanDay > clamped) {
    selectedCustomPlanDay = clamped;
  }

  generatedPlanShareCode = buildShareablePlanCode();
  saveState();
  renderPlansSection();
  renderDashboard();

  if (shouldToast) {
    showToast(`تم ضبط مدة الخطة على ${clamped} ${clamped === 1 ? 'يوم' : 'أيام'}.`);
  }
}

function bindPlansSectionDelegation(container) {
  if (!container || plansSectionDelegationBound) return;
  plansSectionDelegationBound = true;

  container.addEventListener('click', (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;

    // التحكم السريع في عدد أيام الخطة (- / + / اختصارات / حتى الاختبار)
    const stepDaysBtn = target.closest('[data-step-plan-days]');
    if (stepDaysBtn) {
      e.preventDefault();
      e.stopPropagation();
      const delta = parseInt(stepDaysBtn.getAttribute('data-step-plan-days'), 10) || 0;
      const currentDays = Math.max(1, Math.min(90, parseInt(state.customPlan?.days, 10) || 14));
      applyCustomDaysValue(currentDays + delta, false);
      return;
    }

    const quickDaysBtn = target.closest('[data-quick-plan-days]');
    if (quickDaysBtn) {
      e.preventDefault();
      e.stopPropagation();
      const val = parseInt(quickDaysBtn.getAttribute('data-quick-plan-days'), 10) || 14;
      applyCustomDaysValue(val, true);
      return;
    }

    if (target.closest('#syncDaysToExamBtn')) {
      e.preventDefault();
      e.stopPropagation();
      const rem = calcDaysRemaining(state.profile?.examDate);
      if (!state.profile?.examDate || rem <= 0) {
        showToast('تاريخ الاختبار غير محدد أو قد مضى؛ حدده من الإعدادات أولاً.');
        return;
      }
      applyCustomDaysValue(Math.min(90, rem), true);
      return;
    }

    if (target.closest('#startBrandNewPlanBtn')) {
      e.preventDefault();
      e.stopPropagation();
      startBrandNewCustomPlan();
      return;
    }

    const loadArchiveBtn = target.closest('[data-load-archived-plan]');
    if (loadArchiveBtn) {
      e.preventDefault();
      e.stopPropagation();
      loadArchivedCustomPlan(loadArchiveBtn.getAttribute('data-load-archived-plan'));
      return;
    }

    const delArchiveBtn = target.closest('[data-remove-archived-plan]');
    if (delArchiveBtn) {
      e.preventDefault();
      e.stopPropagation();
      removeArchivedCustomPlan(delArchiveBtn.getAttribute('data-remove-archived-plan'));
      return;
    }

    const presetBtn = target.closest('[data-preset-plan]');
    if (presetBtn) {
      e.preventDefault();
      e.stopPropagation();
      applyPresetStudyPlan(presetBtn.getAttribute('data-preset-plan'));
      return;
    }

    const trackBtn = target.closest('[data-custom-track]');
    if (trackBtn) {
      e.preventDefault();
      e.stopPropagation();
      toggleCurriculumTrackForCustomPlan(trackBtn.getAttribute('data-custom-track'));
      return;
    }

    if (target.closest('#saveCustomPlanBtn')) {
      e.preventDefault();
      e.stopPropagation();
      saveCustomPlanSettings();
      return;
    }

    if (target.closest('#saveDayPlanExplicitBtn')) {
      e.preventDefault();
      e.stopPropagation();
      saveCurrentDayPlanExplicitly(selectedCustomPlanDay);
      return;
    }

    const dayBtn = target.closest('[data-plan-day]');
    if (dayBtn) {
      e.preventDefault();
      e.stopPropagation();
      selectedCustomPlanDay = parseInt(dayBtn.getAttribute('data-plan-day'), 10) || 1;
      renderPlansSection();
      renderDashboard();
      return;
    }

    const catBtn = target.closest('[data-day-picker-cat]');
    if (catBtn) {
      e.preventDefault();
      e.stopPropagation();
      dayPickerCategory = catBtn.getAttribute('data-day-picker-cat') || 'lessons';
      renderPlansSection();
      return;
    }

    const secBtn = target.closest('[data-day-lesson-sec]');
    if (secBtn) {
      e.preventDefault();
      e.stopPropagation();
      dayLessonFilterSection = secBtn.getAttribute('data-day-lesson-sec') || 'grammar';
      renderPlansSection();
      return;
    }

    const modGroupBtn = target.closest('[data-day-model-group]');
    if (modGroupBtn) {
      e.preventDefault();
      e.stopPropagation();
      dayModelGroup = modGroupBtn.getAttribute('data-day-model-group') || 'frequent';
      dayModelSubFilter = dayModelGroup === 'frequent' ? 'all' : 'grammar';
      renderPlansSection();
      return;
    }

    const modSubBtn = target.closest('[data-day-model-sub]');
    if (modSubBtn) {
      e.preventDefault();
      e.stopPropagation();
      dayModelSubFilter = modSubBtn.getAttribute('data-day-model-sub') || 'all';
      renderPlansSection();
      return;
    }

    const pickLessonBtn = target.closest('[data-pick-day-lesson]');
    if (pickLessonBtn) {
      e.preventDefault();
      e.stopPropagation();
      handlePlanItemSelection('lesson', pickLessonBtn.getAttribute('data-pick-day-lesson'), selectedCustomPlanDay);
      return;
    }

    const pickModelBtn = target.closest('[data-pick-day-model]');
    if (pickModelBtn) {
      e.preventDefault();
      e.stopPropagation();
      handlePlanItemSelection('model', pickModelBtn.getAttribute('data-pick-day-model'), selectedCustomPlanDay);
      return;
    }

    const remLessonBtn = target.closest('[data-remove-day-lesson]');
    if (remLessonBtn) {
      e.preventDefault();
      e.stopPropagation();
      toggleLessonInDayPlan(selectedCustomPlanDay, remLessonBtn.getAttribute('data-remove-day-lesson'));
      return;
    }

    const remModelBtn = target.closest('[data-remove-day-model]');
    if (remModelBtn) {
      e.preventDefault();
      e.stopPropagation();
      toggleModelInDayPlan(selectedCustomPlanDay, remModelBtn.getAttribute('data-remove-day-model'));
      return;
    }

    const doneLessonBtn = target.closest('[data-day-lesson-done]');
    if (doneLessonBtn) {
      e.preventDefault();
      e.stopPropagation();
      toggleDaySelectedLessonDone(selectedCustomPlanDay, doneLessonBtn.getAttribute('data-day-lesson-done'));
      return;
    }

    const doneModelBtn = target.closest('[data-day-model-done]');
    if (doneModelBtn) {
      e.preventDefault();
      e.stopPropagation();
      toggleDaySelectedModelDone(selectedCustomPlanDay, doneModelBtn.getAttribute('data-day-model-done'));
      return;
    }

    if (target.closest('#addCustomDayTaskBtn')) {
      e.preventDefault();
      e.stopPropagation();
      addCustomTaskToDay(selectedCustomPlanDay);
      return;
    }

    const toggleTaskBtn = target.closest('[data-toggle-task]');
    if (toggleTaskBtn) {
      e.preventDefault();
      e.stopPropagation();
      toggleCustomTaskDone(selectedCustomPlanDay, toggleTaskBtn.getAttribute('data-toggle-task'));
      return;
    }

    const delTaskBtn = target.closest('[data-del-task]');
    if (delTaskBtn) {
      e.preventDefault();
      e.stopPropagation();
      deleteCustomTask(selectedCustomPlanDay, delTaskBtn.getAttribute('data-del-task'));
      return;
    }

    if (target.closest('#generatePlanShareCodeBtn')) {
      e.preventDefault();
      e.stopPropagation();
      generateAndShowPlanCode();
      return;
    }

    if (target.closest('#copyPlanShareCodeBtn')) {
      e.preventDefault();
      e.stopPropagation();
      copyPlanShareCode();
      return;
    }

    if (target.closest('#importPlanCodeBtn')) {
      e.preventDefault();
      e.stopPropagation();
      importPlanFromCodeInput();
    }
  });

  container.addEventListener('input', (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;

    if (target.id === 'customPlanDaysSlider') {
      const val = Math.max(1, Math.min(90, parseInt(target.value, 10) || 14));
      const badge = document.getElementById('customPlanDaysLiveBadge');
      const hiddenInput = document.getElementById('customPlanDaysInput');
      if (badge) badge.textContent = `${val} ${val === 1 ? 'يوم' : 'أيام'}`;
      if (hiddenInput) hiddenInput.value = String(val);
      return;
    }

    if (target.id === 'customPlanDaysInput') {
      const val = Math.max(1, Math.min(90, parseInt(target.value, 10) || 1));
      const slider = document.getElementById('customPlanDaysSlider');
      const badge = document.getElementById('customPlanDaysLiveBadge');
      if (slider) slider.value = String(val);
      if (badge) badge.textContent = `${val} ${val === 1 ? 'يوم' : 'أيام'}`;
      return;
    }

    if (target.id === 'dayLessonSearchInput') {
      dayLessonSearchText = target.value || '';
      renderPlansSection();
    } else if (target.id === 'dayModelSearchInput') {
      dayModelSearchText = target.value || '';
      renderPlansSection();
    }
  });

  container.addEventListener('change', (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.id === 'customPlanDaysSlider') {
      applyCustomDaysValue(target.value, false);
    } else if (target.id === 'customPlanDaysInput') {
      applyCustomDaysValue(target.value, false);
    }
  });

  container.addEventListener('keydown', (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.id === 'newCustomDayTaskInput' && e.key === 'Enter') {
      e.preventDefault();
      addCustomTaskToDay(selectedCustomPlanDay);
    }
  });
}

function renderPlansSection() {
  ensureExtraViewsExist();
  const container = document.getElementById('view-plans');
  if (!container) return;

  bindPlansSectionDelegation(container);
  const isPlansActive = activeNav === 'plans';
  container.classList.toggle('hidden', !isPlansActive);
  container.style.display = isPlansActive ? '' : 'none';
  if (!isPlansActive) return;

  const cp = state.customPlan || getDefaultState().customPlan;
  const savedPlans = Array.isArray(state.savedCustomPlans) ? state.savedCustomPlans : [];
  const totalDays = Math.max(1, Math.min(90, parseInt(cp.days, 10) || 14));
  if (selectedCustomPlanDay > totalDays) selectedCustomPlanDay = 1;

  if (!['grammar', 'reading', 'listening', 'quick'].includes(dayLessonFilterSection)) {
    dayLessonFilterSection = 'grammar';
  }
  if (dayModelGroup === 'basic' && dayModelSubFilter === 'all') {
    dayModelSubFilter = 'grammar';
  }

  const activeTracks = Array.isArray(cp.curriculumPerDay) && cp.curriculumPerDay.length
    ? cp.curriculumPerDay
    : ['grammar', 'reading'];

  const isCustomActive = Boolean(cp.active);
  const currentPreset = state.profile.plan || 'month';
  const daySel = getDayPlanSelections(selectedCustomPlanDay);

  const dayTasks = Array.isArray(cp.dailyTasks?.[String(selectedCustomPlanDay)])
    ? cp.dailyTasks[String(selectedCustomPlanDay)]
    : [];

  const allLessonsCatalog = getAllCurriculumLessonsCatalog();
  const allModelsCatalog = getAllHassaniModelsCatalog();

  const lessonMap = new Map(allLessonsCatalog.map(l => [l.id, l]));
  const modelMap = new Map(allModelsCatalog.map(m => [m.id, m]));

  const filteredLessonsForPicker = allLessonsCatalog.filter(l => {
    const secOk = l.section === dayLessonFilterSection;
    const q = dayLessonSearchText.trim().toLowerCase();
    const txtOk = !q || `${l.title} ${l.sectionLabel} ${l.id}`.toLowerCase().includes(q);
    return secOk && txtOk;
  });

  const filteredModelsForPicker = allModelsCatalog.filter(m => {
    const isFreq =
      String(m.id || '').includes('frequent') ||
      String(m.sectionLabel || '').includes('الأكثر تكراراً');

    if (dayModelGroup === 'frequent') {
      if (!isFreq) return false;
      if (dayModelSubFilter !== 'all') {
        const matchSec =
          (dayModelSubFilter === 'grammar' && (String(m.id).includes('grammar') || String(m.sectionLabel).includes('القرامر'))) ||
          (dayModelSubFilter === 'reading' && (String(m.id).includes('reading') || String(m.sectionLabel).includes('الريدنق'))) ||
          (dayModelSubFilter === 'listening' && (String(m.id).includes('listening') || String(m.sectionLabel).includes('الاستماع')));
        if (!matchSec) return false;
      }
    } else {
      if (isFreq) return false;
      const secMatches =
        String(m.id || '').startsWith(`hassani-${dayModelSubFilter}-`) ||
        (dayModelSubFilter === 'grammar' && String(m.sectionLabel || '').includes('القرامر')) ||
        (dayModelSubFilter === 'reading' && String(m.sectionLabel || '').includes('الريدنق')) ||
        (dayModelSubFilter === 'listening' && String(m.sectionLabel || '').includes('الاستماع'));
      if (!secMatches) return false;
    }

    const q = dayModelSearchText.trim().toLowerCase();
    if (!q) return true;
    const numMatch = /^\d+$/.test(q) ? parseInt(q, 10) : null;
    if (numMatch !== null && m.number === numMatch) return true;
    return `${m.title} ${m.sectionLabel} ${m.number}`.toLowerCase().includes(q);
  });

  const presets = [
    { key: 'week', days: 7, name: 'خطة 7 أيام', desc: 'مراجعة مكثفة وسريعة لتركيز المفاهيم الأساسية قبل الاختبار.' },
    { key: '15days', days: 15, name: 'خطة 15 يوم', desc: 'خطة متوازنة تغطي القرامر والريدنق والاستماع مع تدريب منتظم.' },
    { key: 'month', days: 30, name: 'خطة 30 يوم', desc: 'خطة شاملة ومريحة للتأسيس والتدرج في الوحدات والنماذج.' }
  ];

  const dayButtonsHtml = Array.from({ length: totalDays }, (_, idx) => {
    const dNum = idx + 1;
    const isSelected = dNum === selectedCustomPlanDay;
    const dSel = getDayPlanSelections(dNum);
    const itemsCount = dSel.lessonIds.length + dSel.modelIds.length + ((cp.dailyTasks?.[String(dNum)] || []).length);
    return `
      <button
        type="button"
        data-plan-day="${dNum}"
        class="px-3 py-2 rounded-xl text-xs font-bold cursor-pointer transition flex items-center gap-1.5 shrink-0 ${isSelected ? 'accent-btn' : 'subtle-box'}"
      >
        <span>اليوم ${dNum}</span>
        ${itemsCount > 0 ? `<span class="text-[10px] px-1.5 py-0.2 rounded-full ${isSelected ? 'bg-white/20 text-white' : 'accent-badge'}">${itemsCount}</span>` : ''}
      </button>
    `;
  }).join('');

  const remainingDays = calcDaysRemaining(state.profile?.examDate);

  container.innerHTML = `
    <div class="space-y-6">
      <div class="surface-card rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div class="flex items-start gap-3.5">
          <div class="accent-badge p-2.5 rounded-xl shrink-0">
            ${CALENDAR_PLAN_ICON_SVG}
          </div>
          <div class="space-y-1">
            <h2 class="text-xl font-bold">الخطط والجدول الدراسي</h2>
            <p class="text-xs sm:text-sm" style="color: var(--text-muted);">
              تاريخ الاختبار: <strong style="color: var(--accent-text);">${escapeHtml(state.profile?.examDate || 'غير محدد')}</strong>
              ${state.profile?.examDate ? `• (${remainingDays > 0 ? `باقي ${remainingDays} يوم` : remainingDays === 0 ? 'الاختبار اليوم' : `مضى ${Math.abs(remainingDays)} يوم`})` : ''}
            </p>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2 self-start sm:self-center shrink-0">
          <button
            type="button"
            id="startBrandNewPlanBtn"
            class="accent-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-bold cursor-pointer transition"
          >
            + خطة جديدة
          </button>
          <span class="accent-badge text-xs font-bold px-3 py-1.5 rounded-xl">
            ${isCustomActive ? `${escapeHtml(cp.title)} (${totalDays} يوم)` : getPlanDisplayName(currentPreset)}
          </span>
        </div>
      </div>

      ${savedPlans.length ? `
        <div class="surface-card rounded-2xl p-5 sm:p-6 space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 class="text-base sm:text-lg font-bold">خططك المحفوظة (${savedPlans.length})</h3>
              <p class="text-xs" style="color: var(--text-muted);">
                خططك السابقة محفوظة هنا دون حذف؛ يمكنك فتح أي خطة لتعديلها أو إزالتها من القائمة.
              </p>
            </div>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            ${savedPlans.map(entry => {
              const pObj = entry.plan || {};
              const daysCount = Math.max(1, Math.min(90, parseInt(pObj.days, 10) || 14));
              const selCount = Object.values(pObj.daySelections || {}).reduce(
                (acc, s) => acc + ((s?.lessonIds?.length || 0) + (s?.modelIds?.length || 0)),
                0
              );
              const tasksCount = Object.values(pObj.dailyTasks || {}).reduce(
                (acc, arr) => acc + (Array.isArray(arr) ? arr.length : 0),
                0
              );
              return `
                <div class="subtle-box rounded-2xl p-4 flex flex-col justify-between gap-3">
                  <div class="space-y-1">
                    <div class="flex items-center justify-between gap-2">
                      <span class="accent-badge text-[11px] font-bold px-2.5 py-0.5 rounded-full">${daysCount} أيام</span>
                      ${entry.savedAt ? `<span class="text-[11px]" style="color: var(--text-muted);">${escapeHtml(entry.savedAt)}</span>` : ''}
                    </div>
                    <div class="font-bold text-sm sm:text-base">${escapeHtml(pObj.title || 'خطة محفوظة')}</div>
                    <div class="text-xs" style="color: var(--text-secondary);">
                      ${selCount} درس/نموذج • ${tasksCount} مهمة إضافية
                    </div>
                  </div>
                  <div class="flex items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      data-load-archived-plan="${escapeHtml(entry.id)}"
                      class="accent-btn px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer"
                    >
                      فتح وتعديل الخطة
                    </button>
                    <button
                      type="button"
                      data-remove-archived-plan="${escapeHtml(entry.id)}"
                      class="px-3 py-2 rounded-xl text-xs font-semibold text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                    >
                      حذف من المحفوظات
                    </button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}

      <div class="surface-card rounded-2xl p-5 sm:p-6 space-y-4">
        <div>
          <h3 class="text-base sm:text-lg font-bold">الخطط الجاهزة (7 / 15 / 30 يوم)</h3>
          <p class="text-xs" style="color: var(--text-muted);">اعتماد سريع لإحدى الخطط الجاهزة في المنصة.</p>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
          ${presets.map(p => {
            const isSelected = !isCustomActive && currentPreset === p.key;
            return `
              <div class="subtle-box rounded-2xl p-4 flex flex-col justify-between gap-4" style="${isSelected ? 'border: 2px solid var(--accent-border); box-shadow: 0 0 0 3px var(--accent-soft);' : ''}">
                <div class="space-y-1.5">
                  <div class="flex items-center justify-between gap-2">
                    <span class="accent-badge text-xs font-bold px-2.5 py-0.5 rounded-full">${p.days} أيام</span>
                    ${isSelected ? '<span class="text-xs font-bold text-emerald-300">الخطة الحالية ✓</span>' : ''}
                  </div>
                  <div class="font-bold text-base">${p.name}</div>
                  <p class="text-xs leading-relaxed" style="color: var(--text-secondary);">${p.desc}</p>
                </div>
                <button
                  type="button"
                  data-preset-plan="${p.key}"
                  class="${isSelected ? 'accent-btn' : 'elevated-box'} w-full py-2.5 px-4 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer transition"
                >
                  ${isSelected ? 'مفعّلة حالياً' : `اختيار ${p.name}`}
                </button>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <div class="surface-card rounded-2xl p-5 sm:p-6 space-y-6" style="${isCustomActive ? 'border: 2px solid var(--accent-border); box-shadow: 0 0 0 3px var(--accent-soft);' : ''}">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="space-y-1">
            <div class="flex items-center gap-2">
              <h3 class="text-base sm:text-lg font-bold">تخصيص الخطة وتحديد محتوى كل يوم</h3>
              ${isCustomActive ? '<span class="accent-badge text-[11px] font-bold px-2.5 py-0.5 rounded-full">مفعّلة</span>' : ''}
            </div>
            <p class="text-xs" style="color: var(--text-muted);">
              اختر اسم الخطة وعدد أيامها، ثم اختر اليوم واختر الدروس والنماذج التي ستأخذها فيه واحفظها.
            </p>
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div class="sm:col-span-2 space-y-1.5">
            <label for="customPlanTitleInput" class="block text-xs font-bold" style="color: var(--text-secondary);">اسم الخطة</label>
            <input
              type="text"
              id="customPlanTitleInput"
              value="${escapeHtml(cp.title || 'خطتي المخصصة')}"
              placeholder="مثال: خطة مراجعة ستيب النهائية"
              class="w-full subtle-box rounded-xl px-4 py-2.5 text-xs sm:text-sm outline-none"
            />
          </div>

          <div class="space-y-2 min-w-0">
            <label for="customPlanDaysInput" class="block text-xs font-bold" style="color: var(--text-secondary);">مدة الخطة (1–90 يوم)</label>
            <div class="grid grid-cols-[44px_minmax(0,1fr)_44px] gap-2 items-center">
              <button type="button" data-step-plan-days="-1" aria-label="تقليل يوم" class="subtle-box min-h-11 rounded-xl text-lg font-bold">−</button>
              <input type="number" id="customPlanDaysInput" min="1" max="90" value="${totalDays}" inputmode="numeric" class="w-full min-w-0 subtle-box rounded-xl px-3 py-2.5 text-center text-sm font-bold outline-none" />
              <button type="button" data-step-plan-days="1" aria-label="زيادة يوم" class="subtle-box min-h-11 rounded-xl text-lg font-bold">+</button>
            </div>
            <input type="range" id="customPlanDaysSlider" min="1" max="90" value="${totalDays}" aria-label="شريط اختيار مدة الخطة" class="w-full plan-days-slider" />
            <div class="flex items-center justify-between gap-2">
              <span id="customPlanDaysLiveBadge" class="text-[11px] font-semibold" style="color:var(--text-muted)">${totalDays} ${totalDays === 1 ? 'يوم' : 'أيام'}</span>
              <button type="button" id="syncDaysToExamBtn" class="subtle-box px-3 py-2 rounded-lg text-[11px] sm:text-xs font-semibold">حتى موعد الاختبار</button>
            </div>
            <div class="grid grid-cols-4 gap-1.5">
              ${[7, 14, 15, 30].map(days => `<button type="button" data-quick-plan-days="${days}" class="subtle-box min-h-10 rounded-lg text-[11px] font-bold">${days} يوم</button>`).join('')}
            </div>
          </div>
        </div>

        <div class="space-y-2">
          <div class="text-xs font-bold" style="color: var(--text-secondary);">الأقسام الرئيسية للخطة</div>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            ${CURRICULUM_TRACK_OPTIONS.map(opt => {
              const checked = activeTracks.includes(opt.key);
              return `
                <button
                  type="button"
                  data-custom-track="${opt.key}"
                  class="p-3 rounded-xl text-right cursor-pointer transition flex items-center justify-between gap-2 ${checked ? 'accent-btn' : 'subtle-box'}"
                >
                  <div class="min-w-0">
                    <div class="text-xs sm:text-sm font-bold">${opt.label}</div>
                    <div class="text-[11px] opacity-85 truncate">${opt.desc}</div>
                  </div>
                  <span class="text-xs font-extrabold shrink-0">${checked ? '✓' : '+'}</span>
                </button>
              `;
            }).join('')}
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-end gap-2.5">
          <button
            type="button"
            id="saveCustomPlanBtn"
            class="accent-btn px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer transition"
          >
            حفظ إعدادات الخطة
          </button>
        </div>

        <div class="pt-5 border-t space-y-5" style="border-color: var(--border-color);">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="text-sm sm:text-base font-bold">اختر اليوم لتحديد دروسه ونماذجه:</div>
            <span class="text-xs" style="color: var(--text-muted);">المحدد حالياً: اليوم ${selectedCustomPlanDay} من ${totalDays}</span>
          </div>

          <div class="flex items-center gap-2 overflow-x-auto pb-2">
            ${dayButtonsHtml}
          </div>

          <div class="subtle-box rounded-2xl p-4 sm:p-5 space-y-6">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h4 class="text-sm sm:text-base font-extrabold" style="color: var(--accent-text);">
                  محتوى اليوم ${selectedCustomPlanDay} المحفوظ
                </h4>
                <p class="text-xs" style="color: var(--text-muted);">
                  دروسك ونماذجك المحددة لهذا اليوم (${daySel.lessonIds.length} دروس • ${daySel.modelIds.length} نماذج).
                </p>
              </div>
              <button
                type="button"
                id="saveDayPlanExplicitBtn"
                class="accent-btn px-4 py-2 rounded-xl text-xs font-bold cursor-pointer"
              >
                حفظ اليوم ${selectedCustomPlanDay} ✓
              </button>
            </div>

            <div class="space-y-2.5">
              <div class="text-xs font-bold">الدروس المحددة لليوم ${selectedCustomPlanDay}:</div>
              ${daySel.lessonIds.length ? `
                <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  ${daySel.lessonIds.map(lid => {
                    const lObj = lessonMap.get(lid);
                    if (!lObj) return '';
                    const isDone = daySel.completedLessonIds.includes(lid) || state.completedLessons.includes(lid);
                    return `
                      <div class="elevated-box rounded-xl p-3 flex items-center justify-between gap-2">
                        <div class="min-w-0 space-y-0.5">
                          <div class="flex items-center gap-1.5">
                            <span class="accent-badge text-[10px] font-bold px-2 py-0.5 rounded-full">${escapeHtml(lObj.sectionLabel)}</span>
                            <span class="text-[11px] font-bold text-emerald-300">✓ مختار</span>
                            ${isDone ? '<span class="text-[11px] font-bold text-emerald-300">• منجز</span>' : ''}
                          </div>
                          <div class="text-xs sm:text-sm font-bold truncate">${escapeHtml(lObj.title)}</div>
                        </div>
                        <div class="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            data-day-lesson-done="${lid}"
                            class="subtle-box px-2.5 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer"
                          >
                            ${isDone ? 'إلغاء' : 'إنجاز'}
                          </button>
                          <button
                            type="button"
                            onclick="jumpToLesson('${lObj.section}', '${lObj.id}')"
                            class="accent-btn px-2.5 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer"
                          >
                            فتح
                          </button>
                          <button
                            type="button"
                            data-remove-day-lesson="${lid}"
                            class="px-2 py-1.5 rounded-lg text-[11px] font-semibold text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                          >
                            إزالة
                          </button>
                        </div>
                      </div>
                    `;
                  }).join('')}
                </div>
              ` : `
                <div class="elevated-box rounded-xl p-3.5 text-xs" style="color: var(--text-muted);">
                  لم تحدد دروساً لليوم ${selectedCustomPlanDay} بعد — اخترها من قسم المنهج بالأسفل.
                </div>
              `}
            </div>

            <div class="space-y-2.5">
              <div class="text-xs font-bold">النماذج المحددة لليوم ${selectedCustomPlanDay}:</div>
              ${daySel.modelIds.length ? `
                <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  ${daySel.modelIds.map(mid => {
                    const mObj = modelMap.get(mid);
                    if (!mObj) return '';
                    const isDone = daySel.completedModelIds.includes(mid);
                    return `
                      <div class="elevated-box rounded-xl p-3 flex items-center justify-between gap-2">
                        <div class="min-w-0 space-y-0.5">
                          <div class="flex items-center gap-1.5">
                            <span class="accent-badge text-[10px] font-bold px-2 py-0.5 rounded-full">${escapeHtml(mObj.sectionLabel)}</span>
                            <span class="text-[11px] font-bold text-emerald-300">✓ مختار</span>
                            ${isDone ? '<span class="text-[11px] font-bold text-emerald-300">• منجز</span>' : ''}
                          </div>
                          <div class="text-xs sm:text-sm font-bold truncate">${escapeHtml(mObj.title)}</div>
                        </div>
                        <div class="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            data-day-model-done="${mid}"
                            class="subtle-box px-2.5 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer"
                          >
                            ${isDone ? 'إلغاء' : 'إنجاز'}
                          </button>
                          <button
                            type="button"
                            onclick="navigateTo('hassani')"
                            class="accent-btn px-2.5 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer"
                          >
                            النماذج
                          </button>
                          <button
                            type="button"
                            data-remove-day-model="${mid}"
                            class="px-2 py-1.5 rounded-lg text-[11px] font-semibold text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                          >
                            إزالة
                          </button>
                        </div>
                      </div>
                    `;
                  }).join('')}
                </div>
              ` : `
                <div class="elevated-box rounded-xl p-3.5 text-xs" style="color: var(--text-muted);">
                  لم تحدد نماذج لليوم ${selectedCustomPlanDay} بعد — اخترها من قسم النماذج بالأسفل.
                </div>
              `}
            </div>

            <div class="pt-4 border-t space-y-4" style="border-color: var(--border-color);">
              <div class="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  data-day-picker-cat="lessons"
                  class="py-2.5 px-4 rounded-xl text-xs sm:text-sm font-bold cursor-pointer transition text-center ${dayPickerCategory === 'lessons' ? 'accent-btn' : 'elevated-box'}"
                >
                  دروس المنهج (${daySel.lessonIds.length} مختار)
                </button>
                <button
                  type="button"
                  data-day-picker-cat="models"
                  class="py-2.5 px-4 rounded-xl text-xs sm:text-sm font-bold cursor-pointer transition text-center ${dayPickerCategory === 'models' ? 'accent-btn' : 'elevated-box'}"
                >
                  النماذج (${daySel.modelIds.length} مختار)
                </button>
              </div>

              ${dayPickerCategory === 'lessons' ? `
                <div class="space-y-3">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="text-xs sm:text-sm font-bold">اختر الدروس من المنهج لليوم ${selectedCustomPlanDay}</div>
                    <span class="text-[11px]" style="color: var(--text-muted);">اضغط على الدرس لإضافته أو إزالته</span>
                  </div>

                  <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    ${[
                      { k: 'grammar', lbl: 'القرامر' },
                      { k: 'reading', lbl: 'الريدنق' },
                      { k: 'listening', lbl: 'الاستماع' },
                      { k: 'quick', lbl: 'تأسيس مستعجل' }
                    ].map(tab => `
                      <button
                        type="button"
                        data-day-lesson-sec="${tab.k}"
                        class="py-2 px-3 rounded-xl text-xs font-bold cursor-pointer transition text-center ${dayLessonFilterSection === tab.k ? 'accent-btn' : 'elevated-box'}"
                      >
                        ${tab.lbl}
                      </button>
                    `).join('')}
                  </div>

                  <input
                    type="search"
                    id="dayLessonSearchInput"
                    value="${escapeHtml(dayLessonSearchText)}"
                    placeholder="ابحث باسم الدرس داخل القسم المحدد..."
                    class="w-full elevated-box rounded-xl px-3.5 py-2 text-xs outline-none"
                  />

                  <div class="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-64 overflow-y-auto pr-1">
                    ${filteredLessonsForPicker.length ? filteredLessonsForPicker.map(les => {
                      const selected = daySel.lessonIds.includes(les.id);
                      const otherDays = getOtherDaysForPlanItem('lesson', les.id, selectedCustomPlanDay);
                      const isDark = typeof isDarkThemeActive === 'function' ? isDarkThemeActive() : document.documentElement.classList.contains('dark');
                      const chosenStyle = isDark
                        ? 'border: 1.5px solid rgba(52,211,153,.58); background:linear-gradient(125deg,rgba(16,185,129,.16),rgba(15,23,42,.88) 78%); box-shadow:0 0 0 2px rgba(16,185,129,.12);'
                        : 'border: 1.5px solid rgba(5,150,105,.4); background:linear-gradient(125deg,rgba(16,185,129,.10),rgba(240,253,250,.98) 78%); box-shadow:0 0 0 2px rgba(16,185,129,.08);';
                      return `
                        <button
                          type="button"
                          data-pick-day-lesson="${les.id}"
                          style="${selected ? chosenStyle : ''}"
                          class="p-3 rounded-xl text-right cursor-pointer transition flex items-center justify-between gap-2 ${selected ? (isDark ? 'text-emerald-100' : 'text-emerald-900') : 'elevated-box'}"
                        >
                          <div class="min-w-0">
                            <div class="text-[10px] font-bold opacity-80">${escapeHtml(les.sectionLabel)}</div>
                            <div class="text-xs font-bold truncate">${escapeHtml(les.title)}</div>
                          </div>
                          <span class="text-[10px] sm:text-xs font-extrabold shrink-0 px-2 py-1 rounded-lg ${selected || otherDays.length ? `border border-emerald-400/30 bg-emerald-500/10 ${isDark ? 'text-emerald-300' : 'text-emerald-800'}` : 'subtle-box'}">
                            ${selected ? '✓ لهذا اليوم' : otherDays.length ? `محدد يوم ${otherDays.join('، ')}` : '+ اختيار'}
                          </span>
                        </button>
                      `;
                    }).join('') : `
                      <div class="col-span-2 text-xs py-3 text-center" style="color: var(--text-muted);">لا توجد دروس مطابقة للبحث.</div>
                    `}
                  </div>
                </div>
              ` : `
                <div class="space-y-3">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="text-xs sm:text-sm font-bold">اختر النماذج لليوم ${selectedCustomPlanDay}</div>
                    <span class="text-[11px]" style="color: var(--text-muted);">اضغط على النموذج لإضافته أو إزالته</span>
                  </div>

                  <div class="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      data-day-model-group="frequent"
                      class="py-2.5 px-3 rounded-xl text-xs sm:text-sm font-bold cursor-pointer transition text-center ${dayModelGroup === 'frequent' ? 'accent-btn' : 'elevated-box'}"
                    >
                      الأكثر تكراراً
                    </button>
                    <button
                      type="button"
                      data-day-model-group="basic"
                      class="py-2.5 px-3 rounded-xl text-xs sm:text-sm font-bold cursor-pointer transition text-center ${dayModelGroup === 'basic' ? 'accent-btn' : 'elevated-box'}"
                    >
                      النماذج الأساسية
                    </button>
                  </div>

                  <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    ${dayModelGroup === 'frequent' ? `
                      ${[
                        { k: 'all', lbl: 'الكل' },
                        { k: 'grammar', lbl: 'القرامر' },
                        { k: 'reading', lbl: 'الريدنق' },
                        { k: 'listening', lbl: 'الاستماع' }
                      ].map(sub => `
                        <button
                          type="button"
                          data-day-model-sub="${sub.k}"
                          class="py-2 px-3 rounded-xl text-xs font-bold cursor-pointer transition text-center ${dayModelSubFilter === sub.k ? 'accent-btn' : 'elevated-box'}"
                        >
                          ${sub.lbl}
                        </button>
                      `).join('')}
                    ` : `
                      ${[
                        { k: 'grammar', lbl: 'القرامر' },
                        { k: 'reading', lbl: 'الريدنق' },
                        { k: 'listening', lbl: 'الاستماع' }
                      ].map(sub => `
                        <button
                          type="button"
                          data-day-model-sub="${sub.k}"
                          class="py-2 px-3 rounded-xl text-xs font-bold cursor-pointer transition text-center ${dayModelSubFilter === sub.k ? 'accent-btn' : 'elevated-box'}"
                        >
                          ${sub.lbl}
                        </button>
                      `).join('')}
                    `}
                  </div>

                  <input
                    type="search"
                    id="dayModelSearchInput"
                    value="${escapeHtml(dayModelSearchText)}"
                    placeholder="ابحث برقم النموذج أو عنوانه داخل التصنيف المحدد..."
                    class="w-full elevated-box rounded-xl px-3.5 py-2 text-xs outline-none"
                  />

                  <div class="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-64 overflow-y-auto pr-1">
                    ${filteredModelsForPicker.length ? filteredModelsForPicker.map(mod => {
                      const selected = daySel.modelIds.includes(mod.id);
                      const otherDays = getOtherDaysForPlanItem('model', mod.id, selectedCustomPlanDay);
                      const isDark = typeof isDarkThemeActive === 'function' ? isDarkThemeActive() : document.documentElement.classList.contains('dark');
                      const chosenStyle = isDark
                        ? 'border: 1.5px solid rgba(52,211,153,.58); background:linear-gradient(125deg,rgba(16,185,129,.16),rgba(15,23,42,.88) 78%); box-shadow:0 0 0 2px rgba(16,185,129,.12);'
                        : 'border: 1.5px solid rgba(5,150,105,.4); background:linear-gradient(125deg,rgba(16,185,129,.10),rgba(240,253,250,.98) 78%); box-shadow:0 0 0 2px rgba(16,185,129,.08);';
                      return `
                        <button
                          type="button"
                          data-pick-day-model="${mod.id}"
                          style="${selected ? chosenStyle : ''}"
                          class="p-3 rounded-xl text-right cursor-pointer transition flex items-center justify-between gap-2 ${selected ? (isDark ? 'text-emerald-100' : 'text-emerald-900') : 'elevated-box'}"
                        >
                          <div class="min-w-0">
                            <div class="text-[10px] font-bold opacity-80">${escapeHtml(mod.sectionLabel)}</div>
                            <div class="text-xs font-bold truncate">${escapeHtml(mod.title)}</div>
                          </div>
                          <span class="text-[10px] sm:text-xs font-extrabold shrink-0 px-2 py-1 rounded-lg ${selected || otherDays.length ? `border border-emerald-400/30 bg-emerald-500/10 ${isDark ? 'text-emerald-300' : 'text-emerald-800'}` : 'subtle-box'}">
                            ${selected ? '✓ لهذا اليوم' : otherDays.length ? `محدد يوم ${otherDays.join('، ')}` : '+ اختيار'}
                          </span>
                        </button>
                      `;
                    }).join('') : `
                      <div class="col-span-2 text-xs py-3 text-center" style="color: var(--text-muted);">لا توجد نماذج مطابقة للبحث.</div>
                    `}
                  </div>
                </div>
              `}
            </div>

            <div class="pt-4 border-t space-y-3" style="border-color: var(--border-color);">
              <label for="newCustomDayTaskInput" class="block text-xs font-bold" style="color: var(--accent-text);">
                ملاحظات أو مهام إضافية لليوم ${selectedCustomPlanDay}
              </label>
              <div class="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  id="newCustomDayTaskInput"
                  placeholder="اكتب مهمة إضافية لهذا اليوم..."
                  class="flex-1 elevated-box rounded-xl px-4 py-2.5 text-xs sm:text-sm outline-none"
                />
                <button
                  type="button"
                  id="addCustomDayTaskBtn"
                  class="accent-btn px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer shrink-0"
                >
                  إضافة مهمة
                </button>
              </div>

              <div class="space-y-2">
                ${dayTasks.length ? dayTasks.map(task => `
                  <div class="elevated-box rounded-xl p-3 flex items-center justify-between gap-3">
                    <button
                      type="button"
                      data-toggle-task="${task.id}"
                      class="flex items-center gap-2.5 text-right flex-1 min-w-0 cursor-pointer"
                    >
                      <span class="w-5 h-5 rounded-md flex items-center justify-center text-xs font-bold shrink-0 ${task.done ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40' : 'subtle-box'}">
                        ${task.done ? '✓' : ''}
                      </span>
                      <span class="text-xs sm:text-sm font-semibold break-words ${task.done ? 'line-through opacity-65' : ''}">
                        ${escapeHtml(task.text)}
                      </span>
                    </button>
                    <button
                      type="button"
                      data-del-task="${task.id}"
                      class="text-xs text-rose-400 hover:underline cursor-pointer shrink-0"
                    >
                      حذف
                    </button>
                  </div>
                `).join('') : ''}
              </div>
            </div>
          </div>
        </div>

        <div class="pt-4 border-t space-y-4" style="border-color: var(--border-color);">
          <div class="space-y-1">
            <h4 class="text-sm font-bold">مشاركة كود الخطة واستيراد خطة</h4>
            <p class="text-xs" style="color: var(--text-muted);">
              انسخ كود الخطة لإرساله لأي شخص ليستعمل نفس الخطة والدروس والنماذج المحددة لكل يوم، أو الصق كود خطة لاعتماده.
            </p>
          </div>

          <div class="subtle-box rounded-2xl p-4 space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="text-xs font-bold" style="color: var(--accent-text);">كود الخطة الحالية للمشاركة</span>
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  id="generatePlanShareCodeBtn"
                  class="elevated-box px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  توليد الكود
                </button>
                <button
                  type="button"
                  id="copyPlanShareCodeBtn"
                  class="accent-btn px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  نسخ كود الخطة
                </button>
              </div>
            </div>
            <textarea
              id="planShareCodeBox"
              rows="2"
              readonly
              class="w-full elevated-box rounded-xl p-3 text-xs font-en outline-none resize-none"
            >${escapeHtml(generatedPlanShareCode || buildShareablePlanCode())}</textarea>
          </div>

          <div class="subtle-box rounded-2xl p-4 space-y-2.5">
            <label for="importPlanCodeInput" class="block text-xs font-bold" style="color: var(--accent-text);">
              لصق كود خطة لاعتمادها
            </label>
            <div class="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                id="importPlanCodeInput"
                placeholder="الصق كود الخطة هنا (PLAN-...)"
                class="flex-1 elevated-box rounded-xl px-4 py-2.5 text-xs font-en outline-none"
              />
              <button
                type="button"
                id="importPlanCodeBtn"
                class="accent-btn px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer shrink-0"
              >
                اعتماد الخطة من الكود
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  applySectionFade();
}

function hideDashboardQuickPlanBar() {
  const dash = document.getElementById('view-dashboard');
  if (!dash) return;

  dash.querySelectorAll('div, section, nav').forEach(el => {
    if (el.id === 'todayTasksList' || el.closest('#todayTasksList')) return;
    if (el.id === 'hatemBottomFooter' || el.closest('#hatemBottomFooter')) return;

    const btns = Array.from(el.querySelectorAll('button'));
    if (!btns.length || btns.length > 5) return;

    const texts = btns.map(b => (b.textContent || '').replace(/\s+/g, ' ').trim());
    const looksLikePlanBar =
      texts.some(t => t.includes('خطة شهر') || t.includes('خطة 30')) &&
      texts.some(t => t.includes('خطة 15') || t.includes('خطة أسبوع') || t.includes('خطة 7'));

    const wrapperText = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (looksLikePlanBar && wrapperText.length < 90) {
      el.remove();
    }
  });
}

function renderDashboard() {
  hideDashboardQuickPlanBar();
  arrangeDashboardQuickActionButtons();

  const displayName = (state.profile.name || '').trim() || 'بطل';
  const currentPlan = state.profile.plan || 'month';
  const cp = state.customPlan || getDefaultState().customPlan;
  const isCustomActive = Boolean(cp.active);

  const greetingEl = document.getElementById('greetingTitle');
  if (greetingEl) greetingEl.textContent = `مرحبا ${displayName}.`;

  const planSub = document.getElementById('activePlanSubtitle');
  if (planSub) {
    planSub.textContent = isCustomActive
      ? `${cp.title || 'خطتي المخصصة'} (${cp.days} يوم • اليوم ${selectedCustomPlanDay})`
      : getPlanDisplayName(currentPlan);
  }

  refreshExamCountdownAndWidgets(state.profile.examDate || '');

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

  const badgeEl = document.getElementById('todayTasksBadge');
  const tasksListEl = document.getElementById('todayTasksList');

  if (isCustomActive) {
    const totalDays = Math.max(1, Math.min(90, parseInt(cp.days, 10) || 14));
    if (selectedCustomPlanDay > totalDays) selectedCustomPlanDay = 1;

    const daySel = getDayPlanSelections(selectedCustomPlanDay);
    const dayTasks = Array.isArray(cp.dailyTasks?.[String(selectedCustomPlanDay)])
      ? cp.dailyTasks[String(selectedCustomPlanDay)]
      : [];

    const lessonMap = new Map(getAllCurriculumLessonsCatalog().map(l => [l.id, l]));
    const modelMap = new Map(getAllHassaniModelsCatalog().map(m => [m.id, m]));

    const cardsHtml = [];

    daySel.lessonIds.forEach(lid => {
      const lObj = lessonMap.get(lid);
      if (!lObj) return;
      const isDone = daySel.completedLessonIds.includes(lid) || state.completedLessons.includes(lid);
      const vis = getCompletedLessonVisuals(isDone);
      cardsHtml.push(`
        <div data-completed-lesson="${isDone ? '1' : '0'}" style="${vis.cardStyle}" class="subtle-box rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 transition">
          <div class="space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="accent-badge text-[11px] font-semibold px-2.5 py-0.5 rounded-full">درس • ${escapeHtml(lObj.sectionLabel)}</span>
              ${lObj.duration ? `<span class="text-xs" style="color: var(--text-muted);">${escapeHtml(lObj.duration)}</span>` : ''}
              ${vis.badgeHtml}
            </div>
            <div class="font-bold text-sm ${vis.titleClass}">${escapeHtml(lObj.title)}</div>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onclick="toggleDaySelectedLessonDone(${selectedCustomPlanDay}, '${lObj.id}')"
              class="elevated-box px-3 py-2 rounded-xl text-xs font-semibold cursor-pointer"
            >
              ${isDone ? 'إلغاء' : 'إنجاز'}
            </button>
            <button
              type="button"
              onclick="jumpToLesson('${lObj.section}', '${lObj.id}')"
              style="${vis.completeBtnStyle}"
              class="${isDone ? '' : 'accent-btn'} px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer transition"
            >
              ${isDone ? 'منجز ✓ • فتح الدرس' : 'ابدأ الآن'}
            </button>
          </div>
        </div>
      `);
    });

    daySel.modelIds.forEach(mid => {
      const mObj = modelMap.get(mid);
      if (!mObj) return;
      const isDone = daySel.completedModelIds.includes(mid) || (state.completedHassaniModels || []).includes(mid);
      const vis = getCompletedLessonVisuals(isDone);
      cardsHtml.push(`
        <div data-completed-lesson="${isDone ? '1' : '0'}" style="${vis.cardStyle}" class="subtle-box rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 transition">
          <div class="space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="accent-badge text-[11px] font-semibold px-2.5 py-0.5 rounded-full">نموذج • ${escapeHtml(mObj.sectionLabel)}</span>
              ${vis.badgeHtml}
            </div>
            <div class="font-bold text-sm ${vis.titleClass}">${escapeHtml(mObj.title)}</div>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onclick="toggleDaySelectedModelDone(${selectedCustomPlanDay}, '${mObj.id}')"
              class="elevated-box px-3 py-2 rounded-xl text-xs font-semibold cursor-pointer"
            >
              ${isDone ? 'إلغاء' : 'إنجاز'}
            </button>
            <button
              type="button"
              onclick="navigateTo('hassani')"
              style="${vis.completeBtnStyle}"
              class="${isDone ? '' : 'accent-btn'} px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer transition"
            >
              فتح النماذج
            </button>
          </div>
        </div>
      `);
    });

    dayTasks.forEach(task => {
      const vis = getCompletedLessonVisuals(Boolean(task.done));
      cardsHtml.push(`
        <div data-completed-lesson="${task.done ? '1' : '0'}" style="${vis.cardStyle}" class="subtle-box rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 transition">
          <div class="space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="accent-badge text-[11px] font-semibold px-2.5 py-0.5 rounded-full">مهمة اليوم ${selectedCustomPlanDay}</span>
              ${vis.badgeHtml}
            </div>
            <div class="font-bold text-sm ${task.done ? 'line-through opacity-75' : ''} ${vis.titleClass}">${escapeHtml(task.text)}</div>
          </div>
          <button
            type="button"
            onclick="toggleCustomTaskDone(${selectedCustomPlanDay}, '${task.id}')"
            class="elevated-box px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer shrink-0"
          >
            ${task.done ? 'إلغاء الإنجاز' : 'تحديد كمنجز'}
          </button>
        </div>
      `);
    });

    const totalItems =
      daySel.lessonIds.length +
      daySel.modelIds.length +
      dayTasks.length;

    const doneItems =
      daySel.lessonIds.filter(id => daySel.completedLessonIds.includes(id) || state.completedLessons.includes(id)).length +
      daySel.modelIds.filter(id => daySel.completedModelIds.includes(id) || (state.completedHassaniModels || []).includes(id)).length +
      dayTasks.filter(t => Boolean(t.done)).length;

    if (badgeEl) {
      badgeEl.textContent = totalItems
        ? `اليوم ${selectedCustomPlanDay}: ${doneItems} من ${totalItems} منجز`
        : `اليوم ${selectedCustomPlanDay}: لا توجد عناصر مضافة بعد`;
    }

    if (tasksListEl) {
      tasksListEl.innerHTML = cardsHtml.length
        ? cardsHtml.join('')
        : `
          <div class="subtle-box rounded-xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div class="space-y-1">
              <div class="font-bold text-sm">${escapeHtml(cp.title || 'خطتي المخصصة')} — اليوم ${selectedCustomPlanDay}</div>
              <p class="text-xs" style="color: var(--text-muted);">لم يتم إضافة دروس أو نماذج أو مهام لليوم ${selectedCustomPlanDay} بعد.</p>
            </div>
            <button
              type="button"
              onclick="navigateTo('plans')"
              class="accent-btn px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer shrink-0"
            >
              تحديد محتوى اليوم
            </button>
          </div>
        `;
    }
  } else {
    const todayItems = getPlanLessons(currentPlan);
    const doneToday = todayItems.filter(item => state.completedLessons.includes(item.id)).length;
    if (badgeEl) badgeEl.textContent = `${doneToday} من ${todayItems.length} منجز`;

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
  }

  hideDashboardQuickPlanBar();
  applySectionFade();
}

function jumpToLesson(section, lessonId) {
  activePlanSection = section;
  expandedLessonId = lessonId;
  navigateTo('plan');
}

/* =====================================================================
   الخطة والوحدات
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

  if (!items.length) {
    container.innerHTML = `
      <div class="surface-card rounded-2xl p-8 text-center space-y-2">
        <div class="text-base font-bold">لا توجد دروس محمّلة في هذا القسم حالياً</div>
        <p class="text-xs" style="color: var(--text-muted);">تأكد من تحميل ملف بيانات الدروس (data.js) قبل app.js.</p>
      </div>
    `;
    return;
  }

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
   قسم "نماذج الحساني"
===================================================================== */
(function () {
  const HASSANI_STORAGE_KEY = 'step_hassani_completed_v1';

  const HASSANI_MAIN_SECTIONS = [
    { key: 'grammar', label: 'القرامر', prefix: 'قرامر الحساني' },
    { key: 'reading', label: 'الريدنق', prefix: 'ريدنق الحساني' },
    { key: 'listening', label: 'الاستماع', prefix: 'استماع الحساني' }
  ];

  const FREQUENT_SUB_SECTIONS = [
    { key: 'all', label: 'الكل' },
    { key: 'grammar', label: 'القرامر' },
    { key: 'reading', label: 'الريدنق' },
    { key: 'listening', label: 'الاستماع' }
  ];

  const HASSANI_MODELS = (() => {
    const data = { grammar: [], reading: [], listening: [], frequent: [] };

    HASSANI_MAIN_SECTIONS.forEach(secMeta => {
      const secKey = secMeta.key;
      for (let i = 1; i <= 30; i++) {
        const num = String(i).padStart(2, '0');
        const qId = `hq-${secKey}-${i}`;
        const sourceLabel = `نماذج الحساني (${secMeta.label})`;
        let sampleQuestion = null;

        if (secKey === 'grammar') {
          const isEven = i % 2 === 0;
          sampleQuestion = {
            id: qId,
            source: sourceLabel,
            isFrequent: false,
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
        } else if (secKey === 'reading') {
          sampleQuestion = {
            id: qId,
            source: sourceLabel,
            isFrequent: false,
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
            source: sourceLabel,
            isFrequent: false,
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

        const modelObj = {
          id: `hassani-${secKey}-${i}`,
          number: i,
          section: secKey,
          sectionLabel: secMeta.label,
          source: sourceLabel,
          isFrequent: false,
          pdfUrl: `pdf/hassani-${secKey}-${num}.pdf`,
          title: `${secMeta.prefix} — نموذج ${num}`,
          summary: `اضغط على النموذج لفتح ملف PDF أو البدء على شكل كويز أو تحديده كمكتمل.`,
          questions: [sampleQuestion]
        };

        data[secKey].push(modelObj);
        if (typeof registerCentralModelItem === 'function') {
          registerCentralModelItem(modelObj);
        }
      }
    });

    const frequentGroups = [
      { key: 'grammar', label: 'القرامر' },
      { key: 'reading', label: 'الريدنق' },
      { key: 'listening', label: 'الاستماع' }
    ];

    frequentGroups.forEach(fSec => {
      [1, 2].forEach(idx => {
        const title = `الأكثر تكراراً #${idx} (${fSec.label})`;
        const modelObj = {
          id: `hassani-frequent-${fSec.key}-${idx}`,
          number: idx,
          section: 'frequent',
          targetSection: fSec.key,
          targetSectionLabel: fSec.label,
          sectionLabel: `الأكثر تكراراً • ${fSec.label}`,
          source: `الأكثر تكراراً (${fSec.label})`,
          isFrequent: true,
          pdfUrl: `pdf/most-frequent-${fSec.key}-${idx}.pdf`,
          title,
          summary: `تجميعة الأسئلة الأكثر تكراراً في قسم ${fSec.label} — اضغط لعرض الخيارات.`,
          questions: [
            {
              id: `hq-freq-${fSec.key}-${idx}`,
              section: fSec.key,
              source: title,
              isFrequent: true,
              prompt: `${title}: Select the most accurate answer for this recurring STEP pattern.`,
              options: [
                'Option A — Most frequent rule pattern',
                'Option B — Distractor choice',
                'Option C — Distractor choice',
                'Option D — Distractor choice'
              ],
              correctIndex: 0,
              explanation: `${title}: تدريب على الأنماط الأكثر تكراراً في قسم ${fSec.label}.`
            }
          ]
        };

        data.frequent.push(modelObj);
        if (typeof registerCentralModelItem === 'function') {
          registerCentralModelItem(modelObj);
        }
      });
    });

    return data;
  })();

  window.HASSANI_MODELS_DATA = HASSANI_MODELS;

  let activeHassaniGroup = 'frequent';
  let activeFullSectionTab = 'grammar';
  let activeFrequentSubTab = 'all';
  let expandedHassaniModelId = null;
  let hassaniSearchQuery = '';
  let hassaniSearchAllSections = false;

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

  function findHassaniModelById(modelId) {
    return [
      ...HASSANI_MODELS.grammar,
      ...HASSANI_MODELS.reading,
      ...HASSANI_MODELS.listening,
      ...HASSANI_MODELS.frequent
    ].find(m => m.id === modelId) || null;
  }

  function toggleHassaniModelCard(modelId) {
    expandedHassaniModelId = expandedHassaniModelId === modelId ? null : modelId;

    document.querySelectorAll('[data-hassani-card]').forEach(card => {
      const id = card.getAttribute('data-hassani-card');
      const isOpen = id === expandedHassaniModelId;
      const trigger = card.querySelector('[data-hassani-trigger]');
      const drawer = card.querySelector('[data-hassani-drawer]');
      const chevron = card.querySelector('[data-hassani-chevron]');

      if (trigger) trigger.setAttribute('aria-expanded', String(isOpen));
      if (drawer) {
        drawer.classList.toggle('hidden', !isOpen);
        if (isOpen && typeof triggerSoftFade === 'function') {
          triggerSoftFade(drawer);
        }
      }
      if (chevron) chevron.classList.toggle('rotate-180', isOpen);
    });
  }

  function openHassaniPdf(modelId) {
    const model = findHassaniModelById(modelId);
    if (!model) return;

    const url = model.pdfUrl || `${model.id}.pdf`;
    const win = window.open(url, '_blank', 'noopener,noreferrer');
    if (!win && typeof showToast === 'function') {
      showToast(`ملف PDF: ${url}`);
    }
  }

  function startSingleHassaniModelQuiz(modelId) {
    const model = findHassaniModelById(modelId);
    if (!model) return;

    const questions = Array.isArray(model.questions) ? model.questions : [];
    if (!questions.length) {
      if (typeof showToast === 'function') showToast('لا توجد أسئلة متاحة لهذا النموذج حالياً.');
      return;
    }

    const quizSec = model.targetSection || (model.section === 'frequent' ? 'grammar' : model.section);
    if (typeof startRunner === 'function') {
      startRunner({
        mode: 'hassani_quiz',
        section: quizSec,
        sectionLabel: model.sectionLabel,
        title: `كويز: ${model.title}`,
        lessonId: null,
        questions
      });
    }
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

  function ensureHassaniSectionStructure() {
    const parent = typeof getViewsParentContainer === 'function'
      ? getViewsParentContainer()
      : document.getElementById('view-dashboard')?.parentElement;
    if (!parent) return;

    let sectionEl = document.getElementById('view-hassani');
    if (!sectionEl) {
      sectionEl = document.createElement('section');
      sectionEl.id = 'view-hassani';
      sectionEl.className = 'hidden space-y-6';
      parent.appendChild(sectionEl);
    }

    if (!sectionEl.querySelector('#hassaniModelsList')) {
      sectionEl.innerHTML = `
        <div class="surface-card rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div class="flex items-start gap-3.5">
            ${HASSANI_HEADER_BADGE_ICON_SVG}
            <div class="space-y-1">
              <h2 class="text-xl font-bold">نماذج الحساني والتجميعات</h2>
              <p class="text-xs sm:text-sm" style="color: var(--text-muted);">
                اختر بين <strong>الأكثر تكراراً</strong> أو <strong>النماذج الأساسية</strong>، ثم اضغط على أي نموذج لفتح خياراته: <strong>فتح ملف PDF</strong>، <strong>بدء على شكل كويز</strong>، أو <strong>تحديد كمكتمل</strong>.
              </p>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2 self-start sm:self-center">
            <span id="hassaniResultsCounter" class="accent-badge text-xs font-bold px-3 py-1 rounded-full">
              6 ملفات
            </span>
            <button
              type="button"
              id="hassaniStartSectionQuizBtn"
              class="accent-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer transition inline-flex items-center gap-1.5"
            >
              ${QUIZ_ACTION_ICON_SVG}
              <span>بدء كويز القسم</span>
            </button>
          </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
          <div id="fullModelsSelectorCard" class="lg:col-span-5 surface-card rounded-2xl p-5 flex flex-col justify-between gap-4 cursor-pointer" role="button" tabindex="0">
            <div class="flex items-start justify-between gap-3">
              <div class="flex items-start gap-3">
                <span class="accent-badge w-10 h-10 rounded-xl inline-flex items-center justify-center shrink-0">
                  ${FULL_MODELS_ICON_SVG}
                </span>
                <div class="space-y-1">
                  <span class="subtle-box text-[11px] font-semibold px-2.5 py-0.5 rounded-full inline-block">90 نموذج • 3 أقسام</span>
                  <h3 class="text-base sm:text-lg font-bold">النماذج الأساسية</h3>
                  <p class="text-xs leading-relaxed" style="color: var(--text-muted);">
                    نماذج الحساني الأساسية في القرامر، الريدنق، والاستماع (30 نموذج لكل قسم).
                  </p>
                </div>
              </div>
              <span id="fullModelsActivePill" class="subtle-box text-[11px] font-bold px-2.5 py-1 rounded-full shrink-0">عرض</span>
            </div>
          </div>

          <div id="frequentMainSelectorCard" class="lg:col-span-7 surface-card rounded-2xl p-5 flex flex-col justify-between gap-4 cursor-pointer" role="button" tabindex="0">
            <div class="flex items-start justify-between gap-3">
              <div class="flex items-start gap-3">
                <span class="accent-badge w-10 h-10 rounded-xl inline-flex items-center justify-center shrink-0">
                  ${FREQUENT_STAR_ICON_SVG}
                </span>
                <div class="space-y-1">
                  <div class="flex flex-wrap items-center gap-2">
                    <h3 class="text-lg sm:text-xl font-extrabold">الأكثر تكراراً</h3>
                    <span class="accent-badge text-[11px] font-bold px-2.5 py-0.5 rounded-full">قسم رئيسي • 6 ملفات</span>
                  </div>
                  <p class="text-xs sm:text-sm leading-relaxed" style="color: var(--text-secondary);">
                    الأسئلة والنماذج الأكثر تكراراً في الاختبار مقسمة حسب الأقسام (القرامر، الريدنق، الاستماع).
                  </p>
                </div>
              </div>
              <span id="frequentMainActivePill" class="accent-btn text-xs font-bold px-3 py-1 rounded-xl shrink-0">نشط</span>
            </div>
          </div>
        </div>

        <div id="hassaniActiveGroupContent" class="space-y-4">
          <div id="frequentGroupPanel" class="surface-card rounded-2xl p-4 sm:p-5 space-y-3">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs sm:text-sm font-bold">أقسام الأكثر تكراراً</span>
              <span class="text-[11px]" style="color: var(--text-muted);">اختر القسم لعرض ملفاته</span>
            </div>
            <div class="grid grid-cols-2 sm:grid-cols-4 gap-2" id="frequentSubTabsRow">
              <button type="button" data-freq-sub="all" class="freq-sub-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer text-center">
                الكل (6)
              </button>
              <button type="button" data-freq-sub="grammar" class="freq-sub-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer text-center">
                القرامر (2)
              </button>
              <button type="button" data-freq-sub="reading" class="freq-sub-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer text-center">
                الريدنق (2)
              </button>
              <button type="button" data-freq-sub="listening" class="freq-sub-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer text-center">
                الاستماع (2)
              </button>
            </div>
          </div>

          <div id="fullModelsGroupPanel" class="hidden surface-card rounded-2xl p-4 sm:p-5 space-y-3">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs sm:text-sm font-bold">أقسام النماذج الأساسية (30 نموذج لكل قسم)</span>
              <span class="text-[11px]" style="color: var(--text-muted);">اختر القسم لعرض النماذج</span>
            </div>
            <div class="grid grid-cols-3 gap-2.5" id="fullSectionTabsRow">
              <button type="button" data-full-sec="grammar" class="full-sec-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer text-center">
                القرامر (30)
              </button>
              <button type="button" data-full-sec="reading" class="full-sec-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer text-center">
                الريدنق (30)
              </button>
              <button type="button" data-full-sec="listening" class="full-sec-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer text-center">
                الاستماع (30)
              </button>
            </div>
          </div>

          <div class="surface-card rounded-2xl p-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div class="relative flex-1">
              <input
                type="search"
                id="hassaniSearchInput"
                placeholder="ابحث برقم النموذج أو العنوان (مثال: 05 أو قرامر أو الأكثر تكراراً)..."
                class="w-full subtle-box rounded-xl px-4 py-2.5 text-xs sm:text-sm outline-none"
              />
            </div>

            <button
              type="button"
              id="hassaniScopeBtn"
              class="subtle-box px-3.5 py-2.5 rounded-xl text-xs font-semibold cursor-pointer shrink-0"
            >
              القسم الحالي
            </button>

            <button
              type="button"
              id="hassaniClearSearchBtn"
              class="elevated-box px-3.5 py-2.5 rounded-xl text-xs font-semibold cursor-pointer shrink-0 hidden"
            >
              مسح البحث
            </button>
          </div>

          <div id="hassaniModelsList" class="space-y-3"></div>
        </div>
      `;

    }

    if (!sectionEl.dataset.hassaniEventsBound) {
      sectionEl.dataset.hassaniEventsBound = 'true';
      sectionEl.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const freq = target.closest('#frequentMainSelectorCard');
        const full = target.closest('#fullModelsSelectorCard');
        const freqTab = target.closest('.freq-sub-btn');
        const fullTab = target.closest('.full-sec-btn');
        const scope = target.closest('#hassaniScopeBtn');
        const clear = target.closest('#hassaniClearSearchBtn');
        if (freq || full) {
          activeHassaniGroup = freq ? 'frequent' : 'full';
          expandedHassaniModelId = null;
          renderHassaniModelsSection(true);
        } else if (freqTab) {
          activeHassaniGroup = 'frequent';
          activeFrequentSubTab = freqTab.dataset.freqSub || 'all';
          expandedHassaniModelId = null;
          renderHassaniModelsSection(false);
        } else if (fullTab) {
          activeHassaniGroup = 'full';
          activeFullSectionTab = fullTab.dataset.fullSec || 'grammar';
          expandedHassaniModelId = null;
          renderHassaniModelsSection(false);
        } else if (target.closest('#hassaniStartSectionQuizBtn')) {
          startHassaniSectionQuiz();
        } else if (scope) {
          hassaniSearchAllSections = !hassaniSearchAllSections;
          scope.textContent = hassaniSearchAllSections ? 'بحث في كل الأقسام' : 'القسم الحالي';
          renderHassaniModelsSection(false);
        } else if (clear) {
          hassaniSearchQuery = '';
          const input = sectionEl.querySelector('#hassaniSearchInput');
          if (input) { input.value = ''; input.focus(); }
          clear.classList.add('hidden');
          renderHassaniModelsSection(false);
        }
      });
      sectionEl.addEventListener('keydown', (event) => {
        if ((event.key === 'Enter' || event.key === ' ') && event.target instanceof Element) {
          const card = event.target.closest('#frequentMainSelectorCard, #fullModelsSelectorCard');
          if (!card) return;
          event.preventDefault();
          activeHassaniGroup = card.id === 'frequentMainSelectorCard' ? 'frequent' : 'full';
          expandedHassaniModelId = null;
          renderHassaniModelsSection(true);
        }
      });
      sectionEl.addEventListener('input', (event) => {
        if (event.target?.id !== 'hassaniSearchInput') return;
        hassaniSearchQuery = (event.target.value || '').trim();
        sectionEl.querySelector('#hassaniClearSearchBtn')?.classList.toggle('hidden', !hassaniSearchQuery);
        renderHassaniModelsSection(false);
      });
    }
  }

  function applyProfessionalSelectionFrame(cardEl, isSelected) {
    if (!cardEl) return;
    const isDark = typeof isDarkThemeActive === 'function'
      ? isDarkThemeActive()
      : document.documentElement.classList.contains('dark');

    if (isSelected) {
      cardEl.style.setProperty(
        'border',
        isDark ? '2.5px solid #a5b4fc' : '2.5px solid #4347b6',
        'important'
      );
      cardEl.style.setProperty(
        'box-shadow',
        isDark
          ? '0 0 0 4px rgba(129, 140, 248, 0.24), 0 12px 26px rgba(15, 23, 42, 0.5)'
          : '0 0 0 4px rgba(67, 71, 182, 0.16), 0 10px 22px rgba(67, 71, 182, 0.15)',
        'important'
      );
      cardEl.style.setProperty(
        'background-color',
        isDark ? 'rgba(99, 102, 241, 0.10)' : 'rgba(67, 71, 182, 0.04)',
        'important'
      );
    } else {
      cardEl.style.removeProperty('border');
      cardEl.style.removeProperty('box-shadow');
      cardEl.style.removeProperty('background-color');
    }
  }

  function getFilteredHassaniModels() {
    let sourceList = [];

    if (hassaniSearchAllSections) {
      sourceList = [
        ...HASSANI_MODELS.frequent,
        ...HASSANI_MODELS.grammar,
        ...HASSANI_MODELS.reading,
        ...HASSANI_MODELS.listening
      ];
    } else if (activeHassaniGroup === 'frequent') {
      sourceList = HASSANI_MODELS.frequent.filter(item =>
        activeFrequentSubTab === 'all' ? true : item.targetSection === activeFrequentSubTab
      );
    } else {
      sourceList = HASSANI_MODELS[activeFullSectionTab] || [];
    }

    const q = hassaniSearchQuery.toLowerCase();
    if (!q) return sourceList;

    const numericMatch = q.match(/^\d+$/);
    const parsedNum = numericMatch ? parseInt(q, 10) : null;

    return sourceList.filter(item => {
      const haystack = `${item.title} ${item.summary} ${item.sectionLabel} ${item.source} ${item.number}`.toLowerCase();
      if (haystack.includes(q)) return true;
      if (parsedNum !== null && item.number === parsedNum) return true;
      return false;
    });
  }

  function startHassaniSectionQuiz() {
    const models = getFilteredHassaniModels();
    const questions = models.flatMap(m => Array.isArray(m.questions) ? m.questions : []);

    if (!questions.length) {
      if (typeof showToast === 'function') showToast('لا توجد أسئلة متاحة لكويز هذا القسم حالياً.');
      return;
    }

    let quizTitle = 'كويز نماذج الحساني';
    let sectionLabel = 'نماذج الحساني';
    let runnerSection = 'grammar';

    if (hassaniSearchAllSections) {
      quizTitle = 'كويز شامل — جميع الأقسام';
    } else if (activeHassaniGroup === 'frequent') {
      const subObj = FREQUENT_SUB_SECTIONS.find(s => s.key === activeFrequentSubTab) || FREQUENT_SUB_SECTIONS[0];
      quizTitle = `كويز الأكثر تكراراً — ${subObj.label}`;
      sectionLabel = `الأكثر تكراراً • ${subObj.label}`;
      runnerSection = activeFrequentSubTab === 'all' ? 'grammar' : activeFrequentSubTab;
    } else {
      const secMeta = HASSANI_MAIN_SECTIONS.find(s => s.key === activeFullSectionTab) || HASSANI_MAIN_SECTIONS[0];
      quizTitle = `كويز ${secMeta.label}`;
      sectionLabel = secMeta.label;
      runnerSection = activeFullSectionTab;
    }

    if (typeof startRunner === 'function') {
      startRunner({
        mode: 'hassani_quiz',
        section: runnerSection,
        sectionLabel,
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
    renderHassaniModelsSection(false);

    if (typeof showToast === 'function') {
      showToast(nowCompleted ? 'تم تحديد النموذج كمكتمل.' : 'تم إلغاء تحديد الإتمام.');
    }
  }

  function renderHassaniModelsSection(animateMainGroupSwitch = false) {
    ensureHassaniSectionStructure();
    if (typeof ensureExtraNavButtonsExist === 'function') ensureExtraNavButtonsExist();

    const isFrequentActive = activeHassaniGroup === 'frequent';
    const freqCard = document.getElementById('frequentMainSelectorCard');
    const fullCard = document.getElementById('fullModelsSelectorCard');
    const freqPill = document.getElementById('frequentMainActivePill');
    const fullPill = document.getElementById('fullModelsActivePill');
    const freqPanel = document.getElementById('frequentGroupPanel');
    const fullPanel = document.getElementById('fullModelsGroupPanel');
    const groupContent = document.getElementById('hassaniActiveGroupContent');

    applyProfessionalSelectionFrame(freqCard, isFrequentActive);
    applyProfessionalSelectionFrame(fullCard, !isFrequentActive);

    if (freqPill) {
      freqPill.textContent = isFrequentActive ? 'محدد' : 'عرض';
      freqPill.className = isFrequentActive
        ? 'accent-btn text-xs font-bold px-3 py-1 rounded-xl shrink-0'
        : 'subtle-box text-xs font-bold px-3 py-1 rounded-xl shrink-0';
    }
    if (fullPill) {
      fullPill.textContent = !isFrequentActive ? 'محدد' : 'عرض';
      fullPill.className = !isFrequentActive
        ? 'accent-btn text-xs font-bold px-3 py-1 rounded-xl shrink-0'
        : 'subtle-box text-[11px] font-bold px-2.5 py-1 rounded-full shrink-0';
    }

    if (freqPanel) freqPanel.classList.toggle('hidden', !isFrequentActive);
    if (fullPanel) fullPanel.classList.toggle('hidden', isFrequentActive);

    if (animateMainGroupSwitch && typeof triggerSoftFade === 'function') {
      triggerSoftFade(groupContent);
    }

    document.querySelectorAll('.freq-sub-btn').forEach(btn => {
      const isSubActive = isFrequentActive && btn.dataset.freqSub === activeFrequentSubTab;
      btn.className = `freq-sub-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer text-center ${isSubActive ? 'accent-btn' : 'subtle-box'}`;
    });

    document.querySelectorAll('.full-sec-btn').forEach(btn => {
      const isFullActive = !isFrequentActive && btn.dataset.fullSec === activeFullSectionTab;
      btn.className = `full-sec-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer text-center ${isFullActive ? 'accent-btn' : 'subtle-box'}`;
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
      return;
    }

    const idleBtnStyle = typeof getUncompletedActionBtnStyle === 'function'
      ? getUncompletedActionBtnStyle()
      : '';

    listEl.innerHTML = filtered.map(item => {
      const isCompleted = isHassaniCompleted(item.id);
      const isOpen = expandedHassaniModelId === item.id;
      const numLabel = String(item.number).padStart(2, '0');
      const vis = getUnitLikeCompletedStyle(isCompleted);
      const btnStyle = isCompleted ? vis.completeBtnStyle : idleBtnStyle;

      return `
        <div data-hassani-card="${item.id}" data-completed-lesson="${isCompleted ? '1' : '0'}" style="${vis.cardStyle}" class="surface-card rounded-2xl overflow-hidden transition">
          <button
            type="button"
            data-hassani-trigger="${item.id}"
            aria-expanded="${isOpen}"
            class="w-full p-4 sm:p-5 flex items-center justify-between gap-3 text-right cursor-pointer hover:opacity-95 transition"
          >
            <div class="flex items-start sm:items-center gap-3 min-w-0">
              <span class="accent-badge text-xs font-bold px-2.5 py-1 rounded-lg shrink-0">#${numLabel}</span>
              <div class="min-w-0 space-y-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-bold text-sm sm:text-base ${vis.titleClass}">${escapeHtml(item.title)}</span>
                  ${vis.badgeHtml}
                  ${(hassaniSearchAllSections || isFrequentActive) ? `<span class="text-[11px] px-2 py-0.5 rounded-full subtle-box">${escapeHtml(item.sectionLabel)}</span>` : ''}
                </div>
                <div class="text-xs" style="color: var(--text-muted);">${escapeHtml(item.summary)}</div>
              </div>
            </div>

            <div class="flex items-center gap-2 shrink-0">
              <span class="text-[11px] font-semibold hidden sm:inline" style="color: var(--text-muted);">
                ${isOpen ? 'إغلاق الخيارات' : 'اضغط للخيارات'}
              </span>
              <svg data-hassani-chevron class="w-5 h-5 shrink-0 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}" style="color: ${isCompleted ? '#34d399' : 'var(--text-secondary)'};" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </div>
          </button>

          <div data-hassani-drawer class="${isOpen ? '' : 'hidden'} px-4 sm:px-5 pb-4 sm:pb-5 pt-3 border-t space-y-3" style="border-color: var(--border-color);">
            <div class="text-xs" style="color: var(--text-secondary);">
              اختر طريقة المذاكرة لهذا النموذج:
            </div>
            <div class="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                data-hassani-pdf-btn="${item.id}"
                class="elevated-box px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer transition inline-flex items-center gap-2"
              >
                ${PDF_ACTION_ICON_SVG}
                <span>فتح ملف PDF</span>
              </button>

              <button
                type="button"
                data-hassani-quiz-btn="${item.id}"
                class="accent-btn px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer transition inline-flex items-center gap-2"
              >
                ${QUIZ_ACTION_ICON_SVG}
                <span>بدء على شكل كويز</span>
              </button>

              <button
                type="button"
                data-hassani-complete-btn="${item.id}"
                style="${btnStyle}"
                class="text-xs sm:text-sm px-4 py-2.5 rounded-xl font-semibold cursor-pointer transition"
              >
                ${isCompleted ? 'مكتمل ✓' : 'تحديد كمكتمل'}
              </button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    listEl.onclick = (e) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;
      const trigger = target.closest('[data-hassani-trigger]');
      const pdf = target.closest('[data-hassani-pdf-btn]');
      const quiz = target.closest('[data-hassani-quiz-btn]');
      const complete = target.closest('[data-hassani-complete-btn]');
      if (pdf) {
        e.preventDefault(); e.stopPropagation();
        openHassaniPdf(pdf.getAttribute('data-hassani-pdf-btn'));
      } else if (quiz) {
        e.preventDefault(); e.stopPropagation();
        startSingleHassaniModelQuiz(quiz.getAttribute('data-hassani-quiz-btn'));
      } else if (complete) {
        e.preventDefault(); e.stopPropagation();
        toggleHassaniModelComplete(complete.getAttribute('data-hassani-complete-btn'));
      } else if (trigger) {
        e.preventDefault();
        toggleHassaniModelCard(trigger.getAttribute('data-hassani-trigger'));
      }
    };
  }

  window.renderHassaniModelsSection = renderHassaniModelsSection;
})();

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
      meta: 'مدة مقترحة: 150 دقيقة',
      desc: 'نموذج تجريبي يوضح آلية المحاكاة الكاملة بزمن محدد وتقسيم متوازن للأسئلة (قيد الإنشاء).'
    },
    {
      title: 'محاكاة سريعة للتركيز والسرعة',
      meta: 'مدة مقترحة: 45 دقيقة',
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

function getCleanImportantLinks() {
  const rawLinks = typeof IMPORTANT_LINKS !== 'undefined' && Array.isArray(IMPORTANT_LINKS)
    ? IMPORTANT_LINKS
    : [];

  const filtered = rawLinks.filter(link => {
    const combined = `${link?.title || ''} ${link?.subtitle || ''}`.toLowerCase();
    if (combined.includes('مشرف') || combined.includes('المشرفين') || combined.includes('إدارة القروب')) {
      return false;
    }
    return true;
  });

  const normalized = filtered.map(link => {
    const titleLower = `${link?.title || ''} ${link?.url || ''}`.toLowerCase();
    if (titleLower.includes('الحساني') || titleLower.includes('hassani')) {
      return {
        ...link,
        subtitle: 'مصدر التجميعات وصاحب النماذج وتحديثات عن اختبار ستيب'
      };
    }
    return link;
  });

  if (normalized.length) return normalized;

  return [
    {
      title: 'قناة تجميعات ستيب الحساني',
      subtitle: 'مصدر التجميعات وصاحب النماذج وتحديثات عن اختبار ستيب',
      url: 'https://t.me/STEP_5117'
    },
    {
      title: 'قروب مناقشة ومساعدة STEP (@STEP_5117)',
      subtitle: 'تجمع طلابي للإجابة على الاستفسارات ومشاركة الفائدة',
      url: 'https://t.me/STEP_5117'
    }
  ];
}

function renderLinksSection() {
  ensureExtraViewsExist();
  const grid = document.getElementById('importantLinksGrid');
  if (!grid) return;

  const links = getCleanImportantLinks();

  grid.innerHTML = links.map(link => {
    const isTg = isTelegramResourceLink(link);
    return `
      <a
        href="${link.url}"
        target="_blank"
        rel="noopener noreferrer"
        class="surface-card rounded-2xl p-5 flex items-center justify-between gap-4 hover:opacity-95 transition"
      >
        <div class="space-y-1.5 min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-bold text-base">${escapeHtml(link.title)}</span>
            ${isTg ? getTelegramMarkHtml() : ''}
          </div>
          <div class="text-xs leading-relaxed" style="color: var(--text-muted);">${escapeHtml(link.subtitle)}</div>
        </div>
        <div class="elevated-box w-10 h-10 rounded-xl flex items-center justify-center shrink-0">
          ${isTg ? getTelegramIconSvg('w-5 h-5') : '<span class="text-sm font-bold">↗</span>'}
        </div>
      </a>
    `;
  }).join('');

  applySectionFade();
}

/* =====================================================================
   واجهة الاختبار المستقلة + المؤقت والتقرير التلقائي
===================================================================== */
function stopRunnerTimer() {
  if (runnerTimerInterval) {
    clearInterval(runnerTimerInterval);
    runnerTimerInterval = null;
  }
}

function updateRunnerElapsedUi() {
  const timerEl = document.getElementById('runnerElapsedTimer');
  if (!timerEl) return;
  const mins = Math.floor(runnerElapsedSeconds / 60);
  const secs = runnerElapsedSeconds % 60;
  timerEl.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function startRunnerTimer() {
  stopRunnerTimer();
  runnerElapsedSeconds = 0;
  updateRunnerElapsedUi();
  runnerTimerInterval = setInterval(() => {
    runnerElapsedSeconds += 1;
    updateRunnerElapsedUi();
  }, 1000);
}

function openLessonQuiz(section, lessonId) {
  const units = getSafeUnits();
  const list = section === 'quick' ? getQuickFoundationLessons() : (units[section] || []);
  const lesson = list.find(u => u.id === lessonId);
  if (!lesson || !lesson.questions || !lesson.questions.length) {
    showToast('لا توجد أسئلة متاحة لهذا الدرس.');
    return;
  }

  startRunner({
    mode: 'lesson_quiz',
    section: lesson.section,
    sectionLabel: lesson.sectionLabel,
    title: lesson.title,
    lessonId: lesson.id,
    questions: lesson.questions
  });
}

function startMistakesReview(section) {
  const list = state.mistakes[section] || [];
  if (!list.length) {
    showToast('لا توجد أخطاء محفوظة في هذا القسم.');
    return;
  }

  const labelMap = { grammar: 'القرامر', reading: 'الريدنق', listening: 'الاستماع' };
  startRunner({
    mode: 'mistakes_review',
    section,
    sectionLabel: labelMap[section] || 'بنك الأخطاء',
    title: `مراجعة أخطاء ${labelMap[section] || ''}`,
    lessonId: null,
    questions: list.map(m => ({ ...m }))
  });
}

function startRunner(config) {
  runnerSession = {
    mode: config.mode,
    section: config.section,
    sectionLabel: config.sectionLabel,
    title: config.title,
    lessonId: config.lessonId,
    questions: config.questions,
    currentIndex: 0,
    answers: {},
    finished: false
  };

  const mainApp = document.getElementById('mainApp');
  const quizView = document.getElementById('quizRunnerView');
  if (mainApp) mainApp.classList.add('hidden');
  if (quizView) quizView.classList.remove('hidden');

  startRunnerTimer();
  renderRunnerQuestion();
  resetScrollToTop();
}

function renderRunnerQuestion() {
  if (!runnerSession) return;
  const { questions, currentIndex, sectionLabel, title } = runnerSession;
  const q = questions[currentIndex];
  const total = questions.length;
  const chosenIndex = runnerSession.answers[q.id];
  const hasAnswered = chosenIndex !== undefined;
  const isCorrect = hasAnswered && chosenIndex === q.correctIndex;

  const badgeEl = document.getElementById('runnerSectionBadge');
  const titleEl = document.getElementById('runnerQuizTitle');
  const counterEl = document.getElementById('runnerCounterText');
  const progBar = document.getElementById('runnerProgressBar');

  if (badgeEl) badgeEl.textContent = sectionLabel;
  if (titleEl) titleEl.textContent = title;
  if (counterEl && !counterEl.querySelector('#runnerElapsedTimer')) {
    counterEl.innerHTML = `
      <span>السؤال ${currentIndex + 1} من ${total}</span>
      <span class="mx-1.5 opacity-40">•</span>
      <span id="runnerElapsedTimer" class="font-en font-bold" style="color: var(--accent-text);">00:00</span>
    `;
    updateRunnerElapsedUi();
  } else {
    const firstSpan = counterEl?.querySelector('span');
    if (firstSpan) firstSpan.textContent = `السؤال ${currentIndex + 1} من ${total}`;
  }
  if (progBar) progBar.style.width = `${Math.round(((currentIndex + 1) / total) * 100)}%`;

  const letters = ['A', 'B', 'C', 'D'];
  const stage = document.getElementById('runnerQuestionStage');
  if (!stage) return;

  stage.innerHTML = `
    <div class="space-y-2">
      ${q.source ? `<div class="text-xs font-semibold" style="color: var(--text-muted);">المصدر: ${escapeHtml(q.source)}</div>` : ''}
      <div class="font-en text-base sm:text-lg font-bold leading-relaxed">${escapeHtml(q.prompt)}</div>
    </div>

    <div class="space-y-2.5">
      ${q.options.map((opt, idx) => {
        let optStyle = '';
        let optClass = 'subtle-box hover:opacity-95';
        let statusTag = '';

        if (hasAnswered) {
          if (idx === q.correctIndex) {
            optStyle = 'border-color: rgba(16, 185, 129, 0.55); background-color: rgba(16, 185, 129, 0.14);';
            statusTag = '<span class="text-xs font-bold text-emerald-300">الإجابة الصحيحة ✓</span>';
          } else if (idx === chosenIndex) {
            optStyle = 'border-color: rgba(244, 63, 94, 0.55); background-color: rgba(244, 63, 94, 0.14);';
            statusTag = '<span class="text-xs font-bold text-rose-300">اختيارك ✕</span>';
          } else {
            optStyle = 'opacity: 0.55;';
          }
        }

        return `
          <button
            type="button"
            ${hasAnswered ? 'disabled' : `onclick="selectRunnerOption(${idx})"`}
            style="${optStyle}"
            class="w-full p-3.5 sm:p-4 rounded-xl text-right flex items-center justify-between gap-3 transition cursor-pointer disabled:cursor-default ${optClass}"
          >
            <div class="flex items-center gap-3 min-w-0">
              <span class="font-en w-7 h-7 rounded-lg elevated-box text-xs font-bold flex items-center justify-center shrink-0">
                ${letters[idx] || idx + 1}
              </span>
              <span class="font-en text-sm sm:text-base break-words">${escapeHtml(opt)}</span>
            </div>
            <div class="shrink-0">${statusTag}</div>
          </button>
        `;
      }).join('')}
    </div>

    ${hasAnswered ? `
      <div class="rounded-xl p-4 space-y-1.5 border ${isCorrect ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200' : 'border-rose-500/35 bg-rose-500/10 text-rose-200'}">
        <div class="text-xs font-bold">
          ${isCorrect ? 'إجابة صحيحة — أحسنت!' : 'إجابة غير صحيحة — تم حفظ السؤال تلقائياً في بنك الأخطاء'}
        </div>
        <p class="text-xs sm:text-sm leading-relaxed">${escapeHtml(q.explanation)}</p>
      </div>
    ` : ''}
  `;

  const prevBtn = document.getElementById('runnerPrevBtn');
  const nextBtn = document.getElementById('runnerNextBtn');
  if (prevBtn) prevBtn.disabled = currentIndex === 0;
  if (nextBtn) {
    nextBtn.disabled = !hasAnswered;
    nextBtn.textContent = currentIndex === total - 1 ? 'إنهاء الكويز وعرض التقرير' : 'السؤال التالي';
  }
}

function selectRunnerOption(optionIdx) {
  if (!runnerSession) return;
  const q = runnerSession.questions[runnerSession.currentIndex];
  if (runnerSession.answers[q.id] !== undefined) return;

  runnerSession.answers[q.id] = optionIdx;
  const isCorrect = optionIdx === q.correctIndex;

  if (!isCorrect) {
    addQuestionToMistakes(runnerSession.section, q, optionIdx);
  } else if (runnerSession.mode === 'mistakes_review') {
    removeQuestionFromMistakes(runnerSession.section, q.id);
  }

  saveState();
  renderRunnerQuestion();
}

function runnerPrevQuestion() {
  if (!runnerSession || runnerSession.currentIndex <= 0) return;
  runnerSession.currentIndex -= 1;
  renderRunnerQuestion();
}

function runnerNextQuestion() {
  if (!runnerSession) return;
  const q = runnerSession.questions[runnerSession.currentIndex];
  if (runnerSession.answers[q.id] === undefined) return;

  if (runnerSession.currentIndex < runnerSession.questions.length - 1) {
    runnerSession.currentIndex += 1;
    renderRunnerQuestion();
  } else {
    finishRunnerQuiz();
  }
}

function finishRunnerQuiz() {
  if (!runnerSession) return;
  stopRunnerTimer();
  const elapsed = runnerElapsedSeconds;
  const completedSession = { ...runnerSession };

  if (completedSession.mode === 'lesson_quiz' && completedSession.lessonId) {
    if (!state.completedQuizzes.includes(completedSession.lessonId)) {
      state.completedQuizzes.push(completedSession.lessonId);
    }

    const correct = completedSession.questions.reduce((acc, q) => {
      return acc + (completedSession.answers?.[q.id] === q.correctIndex ? 1 : 0);
    }, 0);

    if (correct === completedSession.questions.length && !state.completedLessons.includes(completedSession.lessonId)) {
      state.completedLessons.push(completedSession.lessonId);
    }
  }

  saveState();
  exitRunnerToPlatform(false);
  openQuizReportModal(completedSession, elapsed);
}

function exitRunnerToPlatform(shouldRerender = true) {
  stopRunnerTimer();
  runnerSession = null;

  const quizView = document.getElementById('quizRunnerView');
  const mainApp = document.getElementById('mainApp');
  if (quizView) quizView.classList.add('hidden');
  if (mainApp) mainApp.classList.remove('hidden');

  if (shouldRerender) {
    renderAll();
  }
  resetScrollToTop();
}

/* =====================================================================
   بنك الأخطاء
===================================================================== */
function addQuestionToMistakes(section, questionObj, userChoiceIdx) {
  const sec = ['grammar', 'reading', 'listening'].includes(section) ? section : 'grammar';
  if (!state.mistakes[sec]) state.mistakes[sec] = [];

  const existingIdx = state.mistakes[sec].findIndex(m => m.id === questionObj.id);
  const entry = {
    ...questionObj,
    lastWrongIndex: userChoiceIdx,
    savedAt: new Date().toLocaleDateString('ar-SA')
  };

  if (existingIdx !== -1) {
    state.mistakes[sec][existingIdx] = entry;
  } else {
    state.mistakes[sec].unshift(entry);
  }
}

function removeQuestionFromMistakes(section, questionId) {
  const sec = ['grammar', 'reading', 'listening'].includes(section) ? section : 'grammar';
  if (!Array.isArray(state.mistakes[sec])) return;
  state.mistakes[sec] = state.mistakes[sec].filter(m => m.id !== questionId);
}

function switchMistakeTab(tab) {
  activeMistakeTab = tab;
  renderMistakesSection();
}

function clearMistakeItem(section, questionId) {
  removeQuestionFromMistakes(section, questionId);
  saveState();
  renderMistakesSection();
  showToast('تمت إزالة السؤال من بنك الأخطاء.');
}

function renderMistakesSection() {
  const counts = {
    grammar: (state.mistakes.grammar || []).length,
    reading: (state.mistakes.reading || []).length,
    listening: (state.mistakes.listening || []).length
  };

  const cg = document.getElementById('mistakeCountGrammar');
  const cr = document.getElementById('mistakeCountReading');
  const cl = document.getElementById('mistakeCountListening');
  if (cg) cg.textContent = counts.grammar;
  if (cr) cr.textContent = counts.reading;
  if (cl) cl.textContent = counts.listening;

  document.querySelectorAll('.mistake-tab-btn').forEach(btn => {
    const active = btn.dataset.mistakeTab === activeMistakeTab;
    btn.className = `mistake-tab-btn py-2.5 px-3 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer transition text-center ${active ? 'accent-btn' : 'subtle-box'}`;
  });

  const list = state.mistakes[activeMistakeTab] || [];
  const reviewBtn = document.getElementById('reviewMistakesBtn');
  if (reviewBtn) {
    reviewBtn.disabled = list.length === 0;
    reviewBtn.onclick = () => startMistakesReview(activeMistakeTab);
  }

  const container = document.getElementById('mistakesList');
  if (!container) return;

  if (!list.length) {
    container.innerHTML = `
      <div class="surface-card rounded-2xl p-8 text-center space-y-2">
        <div class="text-base font-bold">لا توجد أخطاء محفوظة في هذا القسم</div>
        <p class="text-xs" style="color: var(--text-muted);">أي سؤال تخطئ فيه داخل الاختبارات سيُضاف هنا تلقائياً لمراجعته.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = list.map(m => {
    const correctText = m.options?.[m.correctIndex] || '';
    const wrongText = m.lastWrongIndex !== undefined ? (m.options?.[m.lastWrongIndex] || '') : '';
    return `
      <div class="surface-card rounded-2xl p-5 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="accent-badge text-[11px] font-semibold px-2.5 py-0.5 rounded-full">${escapeHtml(m.source || 'اختبار')}</span>
            ${m.savedAt ? `<span class="text-xs" style="color: var(--text-muted);">${escapeHtml(m.savedAt)}</span>` : ''}
          </div>
          <button
            type="button"
            onclick="clearMistakeItem('${activeMistakeTab}', '${m.id}')"
            class="text-xs text-rose-400 hover:underline cursor-pointer"
          >
            إزالة من البنك
          </button>
        </div>

        <div class="font-en text-sm sm:text-base font-bold leading-relaxed">${escapeHtml(m.prompt)}</div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
          ${wrongText ? `
            <div class="rounded-xl p-3 border border-rose-500/35 bg-rose-500/10 text-rose-200">
              <div class="font-bold mb-1">اختيارك السابق:</div>
              <div class="font-en">${escapeHtml(wrongText)}</div>
            </div>
          ` : ''}
          <div class="rounded-xl p-3 border border-emerald-500/35 bg-emerald-500/10 text-emerald-200">
            <div class="font-bold mb-1">الإجابة الصحيحة:</div>
            <div class="font-en">${escapeHtml(correctText)}</div>
          </div>
        </div>

        <p class="text-xs leading-relaxed" style="color: var(--text-secondary);">${escapeHtml(m.explanation || '')}</p>
      </div>
    `;
  }).join('');

  applySectionFade();
}

/* =====================================================================
   الصفحة الشخصية وصورة الحساب والإعدادات
===================================================================== */
function syncAllUserAvatarsEverywhere() {
  const avatarData = state.profile?.avatar || '';
  const initialChar = ((state.profile?.name || '').trim() || 'ح').charAt(0);

  ['sidebarAvatarBox', 'profileAvatarPreview'].forEach(boxId => {
    const box = document.getElementById(boxId);
    if (!box) return;
    if (avatarData) {
      box.innerHTML = `<img src="${avatarData}" alt="صورة الحساب" class="w-full h-full object-cover" />`;
    } else {
      box.textContent = initialChar;
    }
  });
}

function handleAvatarUpload(e) {
  const file = e?.target?.files?.[0];
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) {
    showToast('حجم الصورة كبير؛ اختر صورة أصغر من 2 ميجابايت.');
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    state.profile.avatar = String(reader.result || '');
    saveState();
    syncAllUserAvatarsEverywhere();
    showToast('تم تحديث صورة الحساب.');
  };
  reader.readAsDataURL(file);
}

function removeUserAvatar() {
  state.profile.avatar = '';
  saveState();
  syncAllUserAvatarsEverywhere();
  showToast('تمت إزالة الصورة.');
}

function renderProfileSection() {
  const nameInp = document.getElementById('profileNameInput');
  const dateInp = document.getElementById('profileExamDateInput');
  const planSel = document.getElementById('profilePlanSelect');

  if (nameInp) nameInp.value = state.profile.name || '';
  if (dateInp) dateInp.value = state.profile.examDate || '';
  if (planSel) planSel.value = state.profile.plan || 'month';

  const allLessons = getCoreCurriculumLessons();
  const sLessons = document.getElementById('statLessonsDone');
  const sQuizzes = document.getElementById('statQuizzesDone');
  const sMistakes = document.getElementById('statMistakesTotal');
  if (sLessons) sLessons.textContent = `${state.completedLessons.length} / ${allLessons.length}`;
  if (sQuizzes) sQuizzes.textContent = `${state.completedQuizzes.length} / ${allLessons.length}`;
  if (sMistakes) {
    const mTotal = (state.mistakes.grammar?.length || 0) + (state.mistakes.reading?.length || 0) + (state.mistakes.listening?.length || 0);
    sMistakes.textContent = String(mTotal);
  }

  const progBox = document.getElementById('exportProgressBox');
  if (progBox) {
    progBox.value = buildExportProgressCode();
  }

  syncAllUserAvatarsEverywhere();
  applySectionFade();
}

function buildExportProgressCode() {
  const jsonStr = JSON.stringify(state);
  const bytes = new TextEncoder().encode(jsonStr);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return `STEP-${btoa(bin)}`;
}

function copyExportProgress() {
  const box = document.getElementById('exportProgressBox');
  const code = buildExportProgressCode();
  if (box) {
    box.value = code;
    box.select();
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(code).then(() => showToast('تم نسخ كود التقدم.')).catch(() => {
      document.execCommand('copy');
      showToast('تم نسخ كود التقدم.');
    });
  } else {
    document.execCommand('copy');
    showToast('تم نسخ كود التقدم.');
  }
}

function renderSettingsUI() {
  const isDark = isDarkThemeActive();
  const darkBtn = document.getElementById('modeDarkBtn');
  const lightBtn = document.getElementById('modeLightBtn');
  if (darkBtn) darkBtn.className = `py-3 px-4 rounded-xl text-sm font-semibold cursor-pointer transition ${isDark ? 'accent-btn' : 'subtle-box'}`;
  if (lightBtn) lightBtn.className = `py-3 px-4 rounded-xl text-sm font-semibold cursor-pointer transition ${!isDark ? 'accent-btn' : 'subtle-box'}`;

  const picker = document.getElementById('accentColorPicker');
  const label = document.getElementById('accentHexLabel');
  const curAccent = state.appearance.accent || DEFAULT_ACCENT_COLOR;
  if (picker && picker.value.toLowerCase() !== curAccent.toLowerCase()) {
    picker.value = curAccent;
  }
  if (label) label.textContent = curAccent.toUpperCase();

  document.querySelectorAll('.accent-swatch-btn').forEach(btn => {
    const sw = (btn.dataset.swatch || '').toLowerCase();
    btn.classList.toggle('swatch-selected', sw === curAccent.toLowerCase());
  });

  const settingsName = document.getElementById('settingsNameInput');
  if (settingsName && document.activeElement !== settingsName) {
    settingsName.value = state.profile.name || '';
  }

  const settingsDate = document.getElementById('settingsDateInput');
  if (settingsDate && document.activeElement !== settingsDate) {
    settingsDate.value = state.profile.examDate || '';
  }

  const resetCodeEl = document.getElementById('resetCodeDisplay');
  if (resetCodeEl) resetCodeEl.textContent = currentResetCode;
}

function openResetProgressModal() {
  currentResetCode = generateVerificationCode();
  const codeEl = document.getElementById('resetCodeDisplay');
  const inpEl = document.getElementById('resetCodeInput');
  if (codeEl) codeEl.textContent = currentResetCode;
  if (inpEl) inpEl.value = '';
  document.getElementById('resetModal')?.classList.remove('hidden');
}

function closeResetProgressModal() {
  document.getElementById('resetModal')?.classList.add('hidden');
}

function confirmResetProgress() {
  const inp = (document.getElementById('resetCodeInput')?.value || '').trim().toUpperCase();
  if (inp !== currentResetCode) {
    showToast('رمز التأكيد غير صحيح.');
    return;
  }

  const keepName = state.profile.name;
  const keepDate = state.profile.examDate;
  const keepPlan = state.profile.plan;
  const keepAppearance = { ...state.appearance };

  state = getDefaultState();
  state.onboarded = true;
  state.profile.name = keepName;
  state.profile.examDate = keepDate;
  state.profile.plan = keepPlan;
  state.appearance = keepAppearance;

  saveState();
  closeResetProgressModal();
  renderAll();
  showToast('تم تصفير التقدم بنجاح.');
}

function arrangeDashboardQuickActionButtons() {
  const dash = document.getElementById('view-dashboard');
  if (!dash) return;

  dash.querySelectorAll('button').forEach(btn => {
    const txt = (btn.textContent || '').trim();
    if (txt === 'الانتقال للوحدات') {
      btn.onclick = () => navigateTo('plan');
    }
  });
}

function renderAll() {
  ensureExtraViewsExist();
  ensureExtraNavButtonsExist();
  bindTopTitleToDashboard();

  const nameDisplay = (state.profile.name || '').trim() || 'بطل';
  const sideName = document.getElementById('sidebarUserName');
  const sidePlan = document.getElementById('sidebarPlanLabel');
  if (sideName) sideName.textContent = nameDisplay;
  if (sidePlan) {
    sidePlan.textContent = state.customPlan?.active
      ? (state.customPlan.title || 'خطتي المخصصة')
      : getPlanDisplayName(state.profile.plan || 'month');
  }

  syncAllUserAvatarsEverywhere();
  refreshExamCountdownAndWidgets(state.profile.examDate || '');

  if (activeNav === 'dashboard') renderDashboard();
  else if (activeNav === 'plan') renderPlanSection();
  else if (activeNav === 'plans') renderPlansSection();
  else if (activeNav === 'mistakes') renderMistakesSection();
  else if (activeNav === 'mocks') renderMocksSection();
  else if (activeNav === 'links') renderLinksSection();
  else if (activeNav === 'profile') renderProfileSection();
  else if (activeNav === 'settings') renderSettingsUI();
  else if (activeNav === 'hassani' && typeof window.renderHassaniModelsSection === 'function') {
    window.renderHassaniModelsSection(false);
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* =====================================================================
   ربط النماذج والأحداث عند تحميل الصفحة
===================================================================== */
document.addEventListener('DOMContentLoaded', () => {
  // ربط أزرار القائمة الجانبية في الجوال
  document.getElementById('mobileMenuBtn')?.addEventListener('click', (e) => {
    e.preventDefault();
    openSidebar();
  });
  document.getElementById('openSidebarBtn')?.addEventListener('click', (e) => {
    e.preventDefault();
    openSidebar();
  });
  document.getElementById('closeSidebarBtn')?.addEventListener('click', (e) => {
    e.preventDefault();
    closeSidebar();
  });
  document.getElementById('sidebarBackdrop')?.addEventListener('click', (e) => {
    e.preventDefault();
    closeSidebar();
  });

  // نموذج شاشة الإعداد الأولي
  document.getElementById('onboardingForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const nameVal = (document.getElementById('userNameInput')?.value || '').trim();
    const dateVal = (document.getElementById('examDateInput')?.value || '').trim();
    const planVal = document.getElementById('onboardingPlanInput')?.value || state.profile.plan || 'month';

    if (!nameVal) {
      showToast('اكتب اسمك أو لقبك للمتابعة.');
      return;
    }

    state.onboarded = true;
    state.profile.name = nameVal;
    if (dateVal) state.profile.examDate = dateVal;
    state.profile.plan = planVal;
    applyPlanToUnitsAndSections(planVal);
    saveState();
    syncScreens();
    navigateTo('dashboard');
  });

  // نموذج الصفحة الشخصية
  document.getElementById('profileForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const nameVal = (document.getElementById('profileNameInput')?.value || '').trim();
    const dateVal = (document.getElementById('profileExamDateInput')?.value || '').trim();
    const planVal = document.getElementById('profilePlanSelect')?.value || state.profile.plan || 'month';

    if (!nameVal) {
      showToast('الاسم مطلوب.');
      return;
    }

    applyExamDateChange(dateVal || state.profile.examDate, {
      name: nameVal,
      planKey: planVal,
      rerenderAll: true
    });
    showToast('تم حفظ بياناتك وتحديث الخطة والتاريخ.');
  });

  document.getElementById('settingsProfileForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const nameVal = (document.getElementById('settingsNameInput')?.value || '').trim();
    const dateVal = (document.getElementById('settingsDateInput')?.value || '').trim();
    if (!nameVal) {
      showToast('الاسم مطلوب.');
      document.getElementById('settingsNameInput')?.focus();
      return;
    }
    if (!dateVal) {
      showToast('حدد موعد الاختبار أولاً.');
      document.getElementById('settingsDateInput')?.focus();
      return;
    }
    applyExamDateChange(dateVal, { name: nameVal, rerenderAll: true });
    showToast('تم حفظ بياناتك الشخصية.');
  });

  // تحديث تاريخ الاختبار من الإعدادات فوراً
  const settingsDateEl = document.getElementById('settingsDateInput');
  if (settingsDateEl) {
    settingsDateEl.addEventListener('change', (e) => {
      const val = e.target.value;
      if (val && applyExamDateChange(val)) {
        showToast('تم تحديث موعد الاختبار.');
      }
    });
  }

  // منتقي الألوان في الإعدادات
  const accentPicker = document.getElementById('accentColorPicker');
  if (accentPicker) {
    accentPicker.addEventListener('input', (e) => setAccentColor(e.target.value));
    accentPicker.addEventListener('change', (e) => setAccentColor(e.target.value));
  }

  document.querySelectorAll('.accent-swatch-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const hex = btn.dataset.swatch;
      if (hex) setAccentColor(hex);
    });
  });

  // تهيئة المظهر والشاشات والمصادقة
  applyAppearance();
  syncScreens();
  initAuthAndCloudSync();
});
let selectedCustomDays = 30;

function formatFutureDateISO(daysFromToday) {
  const d = new Date();
  d.setDate(d.getDate() + Number(daysFromToday));
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function setCustomPlanDays(days) {
  const clamped = Math.max(1, Math.min(90, parseInt(days, 10) || 1));
  selectedCustomDays = clamped;

  const display = document.getElementById('customDaysDisplay');
  const slider = document.getElementById('customDaysSlider');
  const targetBadge = document.getElementById('plansPreviewTargetDate');
  const paceSummary = document.getElementById('planPaceSummary');

  if (display) display.textContent = clamped;
  if (slider) slider.value = clamped;
  if (targetBadge) {
    targetBadge.textContent = `موعد الاختبار المتوقع: ${formatFutureDateISO(clamped)}`;
  }

  if (paceSummary) {
    if (clamped <= 5) paceSummary.textContent = 'وتيرة المذاكرة: مكثفة جداً (تركيز على التأسيس السريع والنماذج)';
    else if (clamped <= 14) paceSummary.textContent = 'وتيرة المذاكرة: سريعة ومكثفة يومياً';
    else if (clamped <= 30) paceSummary.textContent = 'وتيرة المذاكرة: متوازنة ومثالية لتغطية جميع الأقسام';
    else paceSummary.textContent = 'وتيرة المذاكرة: مريحة مع وقت كافٍ للمراجعة وحل النماذج';
  }

  document.querySelectorAll('.preset-days-btn').forEach((btn) => {
    const isMatch = Number(btn.dataset.presetDays) === clamped;
    btn.classList.toggle('accent-btn', isMatch);
    btn.classList.toggle('subtle-box', !isMatch);
  });
}

function adjustCustomPlanDays(delta) {
  setCustomPlanDays(selectedCustomDays + delta);
}

function applyCustomDaysPlan() {
  const newExamDate = formatFutureDateISO(selectedCustomDays);

  // ربط الخطة الأقرب تلقائياً حسب عدد الأيام
  let mappedPlan = 'month';
  if (selectedCustomDays <= 4) mappedPlan = 'quick';
  else if (selectedCustomDays <= 10) mappedPlan = 'week';
  else if (selectedCustomDays <= 20) mappedPlan = '15days';

  // تحديث الحقول الموجودة في التطبيق وحفظها
  const profileDate = document.getElementById('profileExamDateInput');
  const settingsDate = document.getElementById('settingsDateInput');
  const profilePlan = document.getElementById('profilePlanSelect');

  if (profileDate) profileDate.value = newExamDate;
  if (settingsDate) settingsDate.value = newExamDate;
  if (profilePlan) profilePlan.value = mappedPlan;

  if (typeof state !== 'undefined' && state.profile) {
    state.profile.examDate = newExamDate;
    state.profile.plan = mappedPlan;
    if (typeof saveState === 'function') saveState();
    if (typeof renderAll === 'function') renderAll();
  }

  if (typeof showToast === 'function') {
    showToast(`تم اعتماد خطة ${selectedCustomDays} يوم (الاختبار: ${newExamDate})`);
  }
  if (typeof navigateTo === 'function') {
    navigateTo('dashboard');
  }
}
