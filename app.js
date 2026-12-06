import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut }
  from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { getFirestore, collection, doc, setDoc, addDoc, updateDoc, deleteDoc, deleteField, onSnapshot, query, where, orderBy, limitToLast, endBefore, getDocs, writeBatch, Timestamp, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
let db = getFirestore(app);
const $ = id => document.getElementById(id);
const EMOJI = ["👍", "❤️", "😂", "😮", "😢", "🔥"];
const STATUS = { online: "в сети", recent: "был(а) в сети недавно", long: "был(а) в сети давно" };

let me, users = {}, chars = {}, mine = [], open = [], current = null, messages = [];
let authorMode = false, universes = [], selectedUniverseId = null, universeItems = [], stopUniverseItems = null, selectedUniverseCategory = "Все";
let selectedChapterId = null; let selectedQuickCategory = "Персонажи"; let pendingLocationSearch = null; let suppressAuthorSnapshotRender = false; let chapterSaveTimer = null;
let activeAuth = auth, activeAuthStop = null, activeAccountKey = "default";
let activePersonaId = "";
const LOCATION_STORE = "characterMessenger.lastLocation.v1";
let pendingLocationRestore = null;
let locationUniverseRestored = false;
function readLastLocation(uid){
  try{return JSON.parse(localStorage.getItem(LOCATION_STORE)||"{}")[uid]||null;}catch{return null;}
}
function saveLastLocation(){
  if(!me)return;
  try{
    const all=JSON.parse(localStorage.getItem(LOCATION_STORE)||"{}");
    all[me.uid]={authorMode:!!authorMode,universeId:selectedUniverseId||"",category:selectedUniverseCategory||"Все",chapterId:selectedChapterId||"",chatId:current||"",chatFilter:chatFilter||"all",savedAt:Date.now()};
    localStorage.setItem(LOCATION_STORE,JSON.stringify(all));
  }catch{}
}

const PERSONA_STORE = "characterMessenger.activePersona.v1";
function loadActivePersona(uid) {
  try { const saved = JSON.parse(localStorage.getItem(PERSONA_STORE) || "{}"); return saved[uid] || ""; } catch { return ""; }
}
function saveActivePersona(uid, personaId) {
  try { const saved = JSON.parse(localStorage.getItem(PERSONA_STORE) || "{}"); saved[uid] = personaId || ""; localStorage.setItem(PERSONA_STORE, JSON.stringify(saved)); } catch {}
}
const ACCOUNT_STORE = "characterMessenger.accounts.v1";
const ACTIVE_ACCOUNT_STORE = "characterMessenger.activeAccount.v1";
const readAccounts = () => { try { return JSON.parse(localStorage.getItem(ACCOUNT_STORE) || "[]"); } catch { return []; } };
const accountAppName = email => "persona-" + btoa(email.trim().toLowerCase()).replace(/[^a-z0-9]/gi, "").slice(0, 24);
function authForAccount(email) {
  const name = accountAppName(email);
  const existing = getApps().find(a => a.name === name);
  return getAuth(existing || initializeApp(firebaseConfig, name));
}
function saveAccount(key, email, name = "") {
  const list = readAccounts().filter(a => a.key !== key);
  list.push({ key, email, name });
  try { localStorage.setItem(ACCOUNT_STORE, JSON.stringify(list)); } catch {}
}
function accountLabel(a) { return a.name || a.email || "Аккаунт"; }
function setActivePersona(id = "") {
  activePersonaId = myChars().some(([charId]) => charId === id) ? id : "";
  if (me) saveActivePersona(me.uid, activePersonaId);
  const select = $("as");
  if (select && [...select.options].some(option => option.value === activePersonaId)) select.value = activePersonaId;
  render();
  renderMessages();
}
function personaLabel() { return activePersonaId ? chars[activePersonaId]?.name || "Персонаж" : users[me?.uid]?.name || "От себя"; }
let subs = [], stopMessages, stopSentMessages, subscribedTo, heartbeat, reply = null, editing = null;
let latestMessages = [], recentSentMessages = [];
let olderMessages = [], oldestMessageDoc = null, loadingOlder = false, hasMoreMessages = true;
let historyLoadedFor = null, historyLoading = null, historyLoadingFor = null;

// ---------- помощники ----------
// h() вставляет строки только как текст, поэтому чужой HTML не выполняется
function h(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.flat().filter(k => k || k === 0));
  return node;
}
const btn = (text, onclick, cls = "") => h("button", { type: "button", textContent: text, className: cls, onclick });
const fail = e => { console.error(e); alert("Ошибка: " + (e.code || e.message)); };
const run = fn => async (...a) => { try { await fn(...a); } catch (e) { fail(e); } };
const isImage = s => typeof s === "string" && s.startsWith("data:image/");
const avatar = (src, name) => isImage(src) ? h("img", { className: "ava", src, alt: "" }) : h("span", { className: "ava" }, [...(name || "?")][0].toUpperCase());

const chats = () => [...mine, ...open.filter(o => !mine.some(m => m.id === o.id))];
const chat = () => chats().find(c => c.id === current);
const isMember = c => c.members.includes(me.uid);
const adminsOf = c => c.admins ?? (c.type === "direct" ? [] : [c.creator || c.members[0]]);
const isAdmin = c => c.type !== "direct" && (c.creator === me.uid || adminsOf(c).includes(me.uid));
const charsOf = c => c.chars ?? [];
const myChars = () => Object.entries(chars).filter(([, c]) => c.owner === me.uid);
const authorName = m => m.persona ? chars[m.persona]?.name || "Удалённый персонаж" : users[m.uid]?.name || "…";
const kindOf = m => m.kind || (m.photo ? "photo" : "text");
const dataOf = m => m.data || m.photo || "";
const preview = m => ({ photo: "📷 Фото" + (m.text ? " · " + m.text : ""), video: "📹 Видео", file: "📄 " + m.fileName, voice: "🎤 Голосовое", poll: "📊 " + m.text }[kindOf(m)] || m.text);
const isOnline = uid => { const t = users[uid]?.lastSeen?.toMillis?.(); return !!t && Date.now() - t < 70000; };
const otherId = c => charsOf(c)[0] || c.members.find(id => id !== me.uid);
const chatName = c => c.type !== "direct" ? c.name : chars[charsOf(c)[0]]?.name || (charsOf(c).length ? "Удалённый персонаж" : users[otherId(c)]?.name || "…");
const chatAvatar = c => c.type === "direct" ? chars[charsOf(c)[0]]?.avatar : c.avatar;
const millis = value => value?.toMillis?.() ?? (value?.seconds ? value.seconds * 1000 : 0);
const readBy = (c, uid) => millis(c.readBy?.[uid]);
const legacyChatPreview = new Map();
const legacyPreviewChecked = new Set();
const unreadCounts = new Map();
const unreadCountRequests = new Map();
function ensureUnreadCount(c) {
  const readAt = readBy(c, me.uid);
  const lastAt = millis(c.lastMessageAt);
  const key = `${me.uid}:${readAt}:${lastAt}`;
  if (!lastAt || (c.lastMessageSender === me.uid) || readAt >= lastAt) {
    unreadCounts.set(c.id, 0);
    return;
  }
  if (unreadCountRequests.get(c.id) === key) return;
  unreadCountRequests.set(c.id, key);
  const since = Timestamp.fromMillis(readAt || 0);
  getDocs(query(collection(db, "chats", c.id, "messages"),
    where("sentAt", ">", since), orderBy("sentAt")))
    .then(snap => {
      if (unreadCountRequests.get(c.id) !== key) return;
      unreadCounts.set(c.id, snap.docs.filter(d => d.data().uid !== me.uid).length);
      render();
    })
    .catch(error => {
      if (unreadCountRequests.get(c.id) === key) unreadCountRequests.delete(c.id);
      if (error.code !== "permission-denied") console.warn("Не удалось посчитать непрочитанные сообщения", error);
    });
}
function ensureLegacyPreview(c) {
  if (c.lastMessageAt || c.lastMessage || legacyPreviewChecked.has(c.id)) return;
  legacyPreviewChecked.add(c.id);
  const database = db;
  const ref = collection(database, "chats", c.id, "messages");
  getDocs(query(ref, orderBy("sentAt"), limitToLast(1))).then(async snap => {
    let docs = snap.docs;
    if (!docs.length) {
      const fallback = await getDocs(query(ref, orderBy("createdAt"), limitToLast(1)));
      docs = fallback.docs;
    }
    if (!docs.length) { legacyChatPreview.set(c.id, null); render(); return; }
    const message = { id: docs[0].id, ...docs[0].data() };
    legacyChatPreview.set(c.id, {
      text: preview(message), kind: kindOf(message), sender: message.uid,
      time: message.sentAt || message.createdAt
    });
    render();
  }).catch(error => {
    legacyPreviewChecked.delete(c.id);
    if (error.code !== "permission-denied") console.warn("Не удалось получить превью чата", error);
  });
}
function messageReceipt(c, m) {
  if (m.uid !== me.uid) return "";
  const sent = millis(m.sentAt) || millis(m.createdAt);
  const readers = c.members.filter(uid => uid !== me.uid && readBy(c, uid) >= sent);
  if (c.type === "direct") return readers.length ? "✓✓" : "✓";
  return readers.length ? ` · прочитали ${readers.length}/${Math.max(1, c.members.length - 1)}` : " · отправлено";
}
function markChatRead(chatId) {
  const activeChat = chat();
  if (!me || document.hidden || current !== chatId
    || !activeChat || !activeChat.members?.includes(me.uid)) return;
  updateDoc(doc(db, "chats", chatId), { [`readBy.${me.uid}`]: serverTimestamp() }).catch(e => {
    if (e.code !== "permission-denied") console.error(e);
  });
}
function isUnread(c) {
  const legacy = legacyChatPreview.get(c.id);
  const sender = c.lastMessageSender || legacy?.sender;
  const sentAt = millis(c.lastMessageAt || legacy?.time);
  return !!sentAt && sender !== me.uid && sentAt > readBy(c, me.uid);
}
function listMessageText(c) {
  const legacy = legacyChatPreview.get(c.id);
  const sender = c.lastMessageSender || legacy?.sender;
  const text = c.lastMessage || legacy?.text || "Нет сообщений";
  const prefix = sender === me.uid ? "Вы: " : "";
  // В личном диалоге сравниваем прочтение с UID второго аккаунта,
  // а не с ID персонажа из поля chars.
  const peerUid = c.members.find(uid => uid !== me.uid);
  const receiptTime = millis(c.lastMessageAt || legacy?.time);
  const receipt = sender === me.uid && c.type === "direct" && peerUid
    ? (readBy(c, peerUid) >= receiptTime && receiptTime ? " ✓✓" : " ✓") : "";
  return prefix + text + receipt;
}
function chatClock(c) {
  const legacy = legacyChatPreview.get(c.id);
  const value = c.lastMessageAt || legacy?.time;
  return value?.toDate?.().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) || "";
}

// ---------- окно ----------
const dlg = $("dlg");
function modal(title, ...body) {
  dlg.replaceChildren(h("h3", {}, title), ...body.flat().filter(Boolean), btn("Закрыть", () => dlg.close(), "ghost"));
  if (!dlg.open) dlg.showModal();
}

// ---------- картинки и файлы ----------
async function compress(file, max = 1280, limit = 700000) {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  for (let side = max; side >= 64; side = Math.round(side * 0.75)) {
    const k = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * k));
    canvas.height = Math.max(1, Math.round(bitmap.height * k));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/jpeg", 0.75);
    if (url.length < limit) return url;
  }
  throw new Error("Картинка слишком большая");
}
const readFile = file => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(r.result);
  r.onerror = () => no(r.error);
  r.readAsDataURL(file);
});
const picker = () => h("input", { type: "file", accept: "image/*" });
const avatarFrom = async input => input.files[0] ? compress(input.files[0], 256, 100000) : null;

// ---------- вход ----------
$("auth").onsubmit = async e => {
  e.preventDefault();
  $("authError").textContent = "";
  const action = e.submitter?.value || $("authAction")?.value || "login";
  const email = $("email").value.trim(), pass = $("password").value, name = $("name").value.trim();
  try {
    if (action === "register") {
      if (!name) throw new Error("Введите имя");
      const { user } = await createUserWithEmailAndPassword(auth, email, pass);
      // Регистрация всегда создаёт профиль в базе основного аккаунта,
      // даже если до этого пользователь переключался на другой аккаунт.
      const mainDb = getFirestore(auth.app);
      await setDoc(doc(mainDb, "users", user.uid), { name, lastSeen: serverTimestamp() });
      saveAccount("default", email, name);
      activateAccount(auth, "default");
    } else {
      const known = readAccounts().find(a => a.email.toLowerCase() === email.toLowerCase());
      const target = known?.key === "default" || !known ? auth : authForAccount(email);
      const credential = await signInWithEmailAndPassword(target, email, pass);
      const key = known?.key || (target === auth ? "default" : accountAppName(email));
      saveAccount(key, email, credential.user.displayName || "");
      activateAccount(target, key);
    }
  } catch (err) {
    console.error("Ошибка входа/регистрации:", err);
    $("authError").textContent = [err.code, err.message].filter(Boolean).join(": ") || "Не удалось выполнить действие";
  }
};
$("logout").onclick = async () => {
  await ping(false).catch(() => {});
  await signOut(activeAuth);
  const others = readAccounts().filter(a => a.key !== activeAccountKey);
  if (others.length) {
    const next = others[0], target = next.key === "default" ? auth : authForAccount(next.email);
    activateAccount(target, next.key);
  } else location.reload();
};
$("profileMenu").onclick = showAccounts;
$("statusBtn").onclick = () => {
  const select = h("select", {}, Object.entries(STATUS).map(([key, value]) => new Option(value, key)));
  select.value = users[me.uid]?.status || "online";
  modal("Мой статус", select, btn("Сохранить", run(async () => {
    await updateDoc(doc(db, "users", me.uid), { status: select.value });
    dlg.close();
  })));
};
function activateAccount(target, key) {
  activeAuthStop?.();
  activeAuthStop = null;
  activeAuth = target;
  db = getFirestore(target.app);
  activeAccountKey = key;
  try { localStorage.setItem(ACTIVE_ACCOUNT_STORE, key); } catch {}
  activeAuthStop = onAuthStateChanged(activeAuth, startUser);
}
let accountDropdown = null;
function closeAccountDropdown() {
  accountDropdown?.remove();
  accountDropdown = null;
}
function showAccounts() {
  if (accountDropdown) { closeAccountDropdown(); return; }
  const entries = readAccounts();
  const rows = entries.map(a => {
    const row = h("div", { className: "account-entry" },
      avatar(null, accountLabel(a)),
      h("span", {}, accountLabel(a), h("small", {}, a.email || "")),
      h("small", { className: "account-current" }, a.key === activeAccountKey ? "● Сейчас" : "Выбрать"));
    row.addEventListener("click", () => {
      closeAccountDropdown();
      if (a.key === activeAccountKey) return;
      const target = a.key === "default" ? auth : authForAccount(a.email);
      activateAccount(target, a.key);
    });
    const remove = btn("×", e => {
      e.stopPropagation();
      if (!confirm("Убрать аккаунт из списка на этом устройстве?")) return;
      const target = a.key === "default" ? auth : authForAccount(a.email);
      const remaining = readAccounts().filter(x => x.key !== a.key);
      try { localStorage.setItem(ACCOUNT_STORE, JSON.stringify(remaining)); } catch {}
      closeAccountDropdown();
      if (a.key === activeAccountKey) {
        signOut(target).then(() => {
          if (remaining.length) {
            const next = remaining[0];
            activateAccount(next.key === "default" ? auth : authForAccount(next.email), next.key);
          } else location.reload();
        }).catch(fail);
      }
    }, "ghost");
    remove.classList.add("account-remove");
    remove.title = "Убрать аккаунт только с этого устройства";
    row.append(remove);
    return row;
  });
  const personaRows = myChars().map(([id, character]) => {
    const row = h("div", { className: "account-entry persona-entry" },
      avatar(character.avatar, character.name),
      h("span", {}, character.name, h("small", {}, "Персонаж этого аккаунта")),
      h("small", { className: "account-current" }, id === activePersonaId ? "● Пишу" : "Выбрать"));
    row.addEventListener("click", () => { closeAccountDropdown(); setActivePersona(id); });
    return row;
  });
  const add = btn("+ Добавить аккаунт", () => {
    closeAccountDropdown();
    const name = h("input", { placeholder: "Имя персонажа (для регистрации)" });
    const email = h("input", { type: "email", placeholder: "Почта аккаунта" });
    const pass = h("input", { type: "password", placeholder: "Пароль (от 6 символов)" });
    modal("Добавить аккаунт", name, email, pass,
      btn("Войти", run(async () => {
        const target = authForAccount(email.value.trim());
        const credential = await signInWithEmailAndPassword(target, email.value.trim(), pass.value);
        const key = accountAppName(email.value.trim());
        saveAccount(key, email.value.trim(), credential.user.displayName || name.value.trim());
        dlg.close();
        activateAccount(target, key);
      })),
      btn("Зарегистрировать", run(async () => {
        if (!name.value.trim()) return alert("Введите имя персонажа");
        const target = authForAccount(email.value.trim());
        const credential = await createUserWithEmailAndPassword(target, email.value.trim(), pass.value);
        await setDoc(doc(getFirestore(target.app), "users", credential.user.uid),
          { name: name.value.trim(), lastSeen: serverTimestamp() });
        const key = accountAppName(email.value.trim());
        saveAccount(key, email.value.trim(), name.value.trim());
        dlg.close();
        activateAccount(target, key);
      })));
  }, "account-add");
  accountDropdown = h("div", { className: "account-dropdown" },
    h("div", { className: "account-dropdown-title" }, "Аккаунты"),
    ...(rows.length ? rows : [h("div", { className: "account-empty" }, "Нет сохранённых аккаунтов")]),
    h("div", { className: "account-dropdown-title persona-section-title" }, "Персонажи этого аккаунта"),
    ...(personaRows.length ? personaRows : [h("div", { className: "account-empty" }, "Созданных персонажей пока нет")]),
    add);
  const anchor = $("profileMenu");
  anchor?.parentElement?.append(accountDropdown);
  document.addEventListener("pointerdown", onAccountOutside, true);
}
function onAccountOutside(event) {
  if (accountDropdown && !accountDropdown.contains(event.target) && !event.target.closest("#profileMenu")) {
    closeAccountDropdown();
    document.removeEventListener("pointerdown", onAccountOutside, true);
  }
}
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && accountDropdown) {
    closeAccountDropdown();
    document.removeEventListener("pointerdown", onAccountOutside, true);
  }
});

function ping(online) {
  if (!me || !users[me.uid]) return Promise.resolve();
  return updateDoc(doc(db, "users", me.uid), { lastSeen: online ? serverTimestamp() : null });
}
document.addEventListener("visibilitychange", () => {
  ping(!document.hidden).catch(console.error);
  if (!document.hidden && current) markChatRead(current);
});

const docsOf = snap => snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
const byId = snap => Object.fromEntries(snap.docs.map(d => [d.id, d.data()]));

function startUser(user) {
  unsubscribe();
  current = null;
  mine = [];
  open = [];
  chars = {};
  users = {};
  resetContext();
  $("app").classList.remove("open");
  me = user;
  activePersonaId = user ? loadActivePersona(user.uid) : "";
  $("auth").hidden = !!user;
  $("app").hidden = !user;
  subs.forEach(stop => stop());
  subs = [];
  stopUniverseItems?.(); stopUniverseItems = null;
  universes = []; universeItems = []; selectedUniverseId = null; authorMode = false;
  pendingLocationRestore = user ? readLastLocation(user.uid) : null;
  locationUniverseRestored = false;
  if(pendingLocationRestore){
    authorMode=!!pendingLocationRestore.authorMode;
    selectedUniverseId=pendingLocationRestore.universeId||null;
    selectedUniverseCategory=pendingLocationRestore.category||"Все";
    selectedChapterId=pendingLocationRestore.chapterId||null;
    chatFilter=pendingLocationRestore.chatFilter||"all";
  }else{
    selectedUniverseCategory="Все";selectedChapterId=null;chatFilter="all";
  }
  $("section").classList.toggle("author-mode",authorMode);
  $("authorPage").hidden=!authorMode;
  $("chatFilters").querySelectorAll("button").forEach(b=>b.classList.toggle("selected",b.dataset.filter===(authorMode?"author":chatFilter)));
  users = {};
  clearInterval(heartbeat);
  if (!user) { $("auth").hidden = false; $("app").hidden = true; return; }
  const known = readAccounts().find(a => a.key === activeAccountKey);
  saveAccount(activeAccountKey, user.email || known?.email || "", users[user.uid]?.name || "");

  subs.push(onSnapshot(collection(db, "users"), snap => {
    const had = !!users[me.uid];
    users = byId(snap);
    if (users[me.uid]?.name) saveAccount(activeAccountKey, me.email || "", users[me.uid].name);
    if (!users[me.uid] && !snap.metadata.fromCache) setTimeout(() => {
      if (!users[me.uid]) setDoc(doc(db, "users", me.uid), { name: me.email.split("@")[0], lastSeen: serverTimestamp() }).catch(fail);
    }, 3000);
    if (!had) ping(true).catch(console.error);
    render(); renderMessages();
  }, fail));
  subs.push(onSnapshot(query(collection(db, "universes"), where("owner", "==", user.uid)), snap => {
    universes = docsOf(snap).sort((a, b) => (b.updatedAt?.seconds || 0) - (a.updatedAt?.seconds || 0));
    if(pendingLocationRestore&&!locationUniverseRestored){
      locationUniverseRestored=true;
      const wanted=pendingLocationRestore.universeId;
      if(wanted&&universes.some(u=>u.id===wanted)){
        const category=pendingLocationRestore.category||"Все";
        selectUniverse(wanted);
        selectedUniverseCategory=category;
      }else if(wanted){
        selectedUniverseId=null;
        selectedUniverseCategory="Все";
      }
      renderAuthorPage();
    }else{
      if (selectedUniverseId && !universes.some(u => u.id === selectedUniverseId)) selectUniverse(null);
      if (authorMode) renderAuthorPage();
    }
  }, fail));
  subs.push(onSnapshot(collection(db, "chars"), snap => {
    chars = byId(snap);
    if (activePersonaId && !myChars().some(([id]) => id === activePersonaId)) setActivePersona("");
    render(); renderMessages();
  }, fail));
  subs.push(onSnapshot(query(collection(db, "chats"), where("members", "array-contains", user.uid)), snap => {
    mine = docsOf(snap);
    if(pendingLocationRestore&&!pendingLocationRestore.authorMode&&pendingLocationRestore.chatId){
      const wanted=pendingLocationRestore.chatId;
      pendingLocationRestore=null;
      if(mine.some(c=>c.id===wanted))openChat(wanted);
      else render();
    }else render();
    renderMessages();
  }, fail));
  subs.push(onSnapshot(query(collection(db, "chats"), where("type", "in", ["group", "channel"])), snap => { open = docsOf(snap); render(); }, fail));
  heartbeat = setInterval(() => { ping(true).catch(console.error); render(); }, 30000);
}
const saved = readAccounts();
const preferredKey = (() => { try { return localStorage.getItem(ACTIVE_ACCOUNT_STORE); } catch { return null; } })();
const preferredEntry = saved.find(a => a.key === preferredKey);
if (preferredEntry && preferredEntry.key !== "default") {
  activateAccount(authForAccount(preferredEntry.email), preferredEntry.key);
} else {
  activateAccount(auth, "default");
}

// ---------- списки и шапка ----------
let chatFilter = "all";
$("chatFilters").addEventListener("click", e => {
  const button = e.target.closest("button[data-filter]");
  if (!button) return;
  chatFilter = button.dataset.filter;
  saveLastLocation();
  $("chatFilters").querySelectorAll("button").forEach(b => b.classList.toggle("selected", b === button));
  if (chatFilter === "author") { showAuthorPage(); return; }
  authorMode = false;
  $("section").classList.remove("author-mode");
  $("authorPage").hidden = true;
  render();
});
function item(src, name, note, onclick, active) {
  return h("li", { onclick, className: active ? "active" : "" }, avatar(src, name), h("span", {}, name), h("small", {}, note));
}

function render() {
  if (!me) return;
  saveLastLocation();
  if (authorMode) { renderAuthorPage(); return; }
  $("me").textContent = activePersonaId ? (chars[activePersonaId]?.name || users[me.uid]?.name || "") : (users[me.uid]?.name || "");
  $("myStatus").textContent = activePersonaId
    ? (STATUS[chars[activePersonaId]?.status] || "персонаж")
    : (STATUS[users[me.uid]?.status] || (isOnline(me.uid) ? "в сети" : "не в сети"));
  const icon = { group: "👥", channel: "📢", direct: "" };
  const time = c => c.updatedAt?.seconds ?? 1e12;

  const archived = c => c.archivedBy?.[me.uid] === true;
  const addChatItem = (c, target, isArchived = false) => {
    ensureUnreadCount(c);
    const unread = unreadCounts.get(c.id) || 0;
    const main = h("div", { className: "chat-item-main" },
      h("div", { className: "chat-item-title" }, h("b", {}, chatName(c)), h("time", {}, chatClock(c))),
      h("div", { className: "chat-item-preview" },
        h("span", { className: "chat-item-preview-text" }, listMessageText(c)),
        unread > 0 && h("span", { className: "unread-count", title: `Непрочитанных сообщений: ${unread}` }, unread > 99 ? "99+" : String(unread))));
    const li = h("li", { onclick: () => openChat(c.id), className: (c.id === current ? "active " : "") + "chat-list-item" },
      avatar(chatAvatar(c), chatName(c)), main);
    li.append(
      btn(isArchived ? "↩" : "⋯", e => {
        e.stopPropagation();
        if (!confirm(isArchived ? "Вернуть чат из архива?" : "Переместить чат в архив?")) return;
        updateDoc(doc(db, "chats", c.id), {
          [`archivedBy.${me.uid}`]: isArchived ? deleteField() : true
        }).catch(fail);
      }, "ghost"),
      btn("🗑", e => {
        e.stopPropagation();
        if (!confirm(`Удалить диалог «${chatName(c)}» из вашего списка? Переписка у остальных участников сохранится.`)) return;
        updateDoc(doc(db, "chats", c.id), {
          [`deletedBy.${me.uid}`]: serverTimestamp()
        }).then(() => {
          if (current === c.id) closeChat();
        }).catch(fail);
      }, "ghost chat-delete")
    );
    target.push(li);
  };
  const chatItems = [], archiveItems = [];
  mine.filter(isMember).filter(c => !c.deletedBy?.[me.uid] || millis(c.lastMessageAt) > millis(c.deletedBy[me.uid])).sort((a, b) =>
    (millis(b.lastMessageAt || legacyChatPreview.get(b.id)?.time) || time(b))
      - (millis(a.lastMessageAt || legacyChatPreview.get(a.id)?.time) || time(a))).forEach(c => {
    ensureLegacyPreview(c);
    if (archived(c)) addChatItem(c, archiveItems, true);
    else if (chatFilter === "all" || c.type === chatFilter) addChatItem(c, chatItems, false);
  });
  $("chats").replaceChildren(...chatItems);
  $("archive").replaceChildren(...archiveItems);
  $("public").replaceChildren(...open.filter(c => !isMember(c))
    .map(c => item(c.avatar, c.name, icon[c.type], () => openChat(c.id), c.id === current)));
  $("chars").replaceChildren(...myChars().map(([id, c]) => {
    const li = item(c.avatar, c.name, STATUS[c.status], run(() => openDirect(id, true)));
    li.append(btn("▤", e => { e.stopPropagation(); viewCharProfile(id); }, "ghost"));
    li.append(btn("✎", e => { e.stopPropagation(); editChar(id); }, "ghost"));
    return li;
  }));
  $("users").replaceChildren(...Object.keys(users).filter(id => id !== me.uid)
    .map(id => item(null, users[id].name, STATUS[users[id].status] || (isOnline(id) ? "в сети" : "не в сети"), run(() => openDirect(id, false)))));

  const c = chat();
  // новый чат может ещё не прийти из базы; закрываем только тот, что пропал
  if (current && !c && subscribedTo === current) return closeChat();
  if (!c) return;
  const member = isMember(c);
  $("title").textContent = chatName(c);
  $("headAvatar").hidden = c.type !== "channel";
  $("headAvatar").replaceChildren(avatar(c.avatar, chatName(c)));
  const ch = chars[charsOf(c)[0]];
  $("infoBtn").title = "Писать от имени: " + personaLabel();
  $("subtitle").textContent =
    c.type === "channel" ? `подписчиков: ${c.members.length}` :
    c.type === "group" ? `участников: ${c.members.length}, в сети: ${c.members.filter(isOnline).length}` :
    charsOf(c).length ? STATUS[ch?.status] || "" : isOnline(otherId(c)) ? "в сети" : "не в сети";

  for (const id of ["searchBtn", "infoBtn", "moreBtn"]) $(id).hidden = !member;
  $("moreMenu").hidden = true;
  applyChatLook(c);
  $("join").hidden = member;
  $("composer").hidden = !member || c.type === "channel";

  const select = $("as");
  select.replaceChildren(new Option("От себя", ""),
    ...myChars().map(([id, x]) => new Option(x.name, id)));
  select.value = activePersonaId;
  select.onchange = () => setActivePersona(select.value);

  // переписку видят только участники
  if (member && subscribedTo !== c.id) subscribe(c.id);
  if (!member) unsubscribe();
}

function openChatPersonaPicker() {
  if (!me || !chat()) return;
  const options = [["", users[me.uid]?.name || "От себя"], ...myChars().map(([id, c]) => [id, c.name])];
  const currentLabel = h("p", { className: "persona-picker-current" }, "Сейчас пишете: " + personaLabel());
  const list = h("div", { className: "persona-picker-list" }, options.map(([id, name]) =>
    h("button", { type: "button", className: "persona-picker-option" + (activePersonaId === id ? " selected" : ""),
      onclick: () => { setActivePersona(id); dlg.close(); } },
      avatar(id ? chars[id]?.avatar : "", name), h("span", {}, name),
      activePersonaId === id ? h("span", { className: "persona-picker-check" }, "✓") : null)));
  modal("📞 Писать от имени", currentLabel, list,
    btn("Информация о чате", () => { dlg.close(); openChatInfo(); }, "ghost"));
}

// ---------- открытие чата ----------
function unsubscribe() {
  clearInlineCommentListeners();
  stopMessages?.();
  stopSentMessages?.();
  stopMessages = stopSentMessages = subscribedTo = null;
  latestMessages = [];
  recentSentMessages = [];
  messages = [];
  olderMessages = [];
  oldestMessageDoc = null;
  loadingOlder = false;
  hasMoreMessages = true;
  historyLoadedFor = null;
  $("messages").replaceChildren();
  $("pinned").hidden = true;
}
function refreshVisibleMessages() {
  const all = [...olderMessages, ...latestMessages, ...recentSentMessages];
  const unique = new Map(all.map(m => [m.id, m]));
  const channelFeed = chat()?.type === "channel";
  messages = [...unique.values()].sort((a, b) => {
    const order = (a.createdAt?.toMillis?.() ?? 0) - (b.createdAt?.toMillis?.() ?? 0);
    return channelFeed ? -order : order;
  });
}

async function loadEntireHistory(chatId) {
  if (historyLoadedFor === chatId) return;
  if (historyLoading) {
    if (historyLoadingFor === chatId) return historyLoading;
    await historyLoading.catch(() => {});
    return loadEntireHistory(chatId);
  }

  historyLoadingFor = chatId;
  historyLoading = (async () => {
    const ref = collection(db, "chats", chatId, "messages");
    let collected = [...olderMessages];
    let cursor = oldestMessageDoc;

    // Если подписка ещё не успела выставить курсор, начинаем с последних 300.
    if (!cursor) {
      const firstPage = await getDocs(query(ref, orderBy("createdAt"), limitToLast(300)));
      const docs = docsOf(firstPage);
      collected = [...docs, ...collected];
      cursor = firstPage.docs[0] || null;
      if (firstPage.docs.length < 300) {
        if (subscribedTo === chatId) {
          olderMessages = collected;
          oldestMessageDoc = cursor;
          hasMoreMessages = false;
          historyLoadedFor = chatId;
          refreshVisibleMessages();
          renderMessages();
        }
        return;
      }
    }

    while (cursor) {
      const page = await getDocs(query(ref, orderBy("createdAt"), endBefore(cursor), limitToLast(300)));
      if (subscribedTo !== chatId) return;
      if (!page.docs.length) break;
      const batch = docsOf(page);
      collected = [...batch, ...collected];
      cursor = page.docs[0];
      if (page.docs.length < 300) break;
    }

    if (subscribedTo !== chatId) return;
    olderMessages = collected;
    oldestMessageDoc = cursor;
    hasMoreMessages = false;
    historyLoadedFor = chatId;
    refreshVisibleMessages();
    renderMessages();
  })();

  const task = historyLoading;
  try { await task; }
  finally {
    if (historyLoading === task) {
      historyLoading = null;
      historyLoadingFor = null;
    }
  }
}

function subscribe(id) {
  unsubscribe();
  subscribedTo = id;
  const ref = collection(db, "chats", id, "messages");

  // Основная лента и подгрузка старых сообщений идут по отображаемой дате.
  stopMessages = onSnapshot(query(ref, orderBy("createdAt"), limitToLast(300)), snap => {
    if (subscribedTo !== id) return;
    const box = $("messages");
    const hadMessages = messages.length > 0;
    const channelFeed = chat()?.type === "channel";
    const atEdge = !hadMessages || (channelFeed
      ? box.scrollTop < 80
      : box.scrollHeight - box.scrollTop - box.clientHeight < 80);
    const previousLast = channelFeed
      ? messages[0]?.createdAt?.toMillis?.() ?? -Infinity
      : messages[messages.length - 1]?.createdAt?.toMillis?.() ?? Infinity;
    const incoming = docsOf(snap);
    const backdated = hadMessages && incoming.some(m => !messages.some(old => old.id === m.id)
      && (channelFeed
        ? (m.createdAt?.toMillis?.() ?? 0) > previousLast
        : (m.createdAt?.toMillis?.() ?? 0) < previousLast));
    latestMessages = incoming;
    if (!olderMessages.length) oldestMessageDoc = snap.docs[0] || oldestMessageDoc;
    hasMoreMessages = snap.docs.length === 300 || olderMessages.length > 0;
    refreshVisibleMessages();
    renderMessages();
    if (atEdge && !backdated) {
      if (channelFeed) box.scrollTop = 0;
      else scrollDown();
    }
  }, e => { if (subscribedTo === id) fail(e); });

  // Эта подписка не даёт потерять новое сообщение, если ему задали старую дату:
  // оно может оказаться за пределами последних 300 документов по createdAt.
  stopSentMessages = onSnapshot(query(ref, orderBy("sentAt"), limitToLast(300)), snap => {
    if (subscribedTo !== id) return;
    const before = new Set(messages.map(m => m.id));
    const channelFeed = chat()?.type === "channel";
    const previousLast = channelFeed
      ? messages[0]?.createdAt?.toMillis?.() ?? -Infinity
      : messages[messages.length - 1]?.createdAt?.toMillis?.() ?? Infinity;
    const incoming = docsOf(snap);
    const backdated = incoming.some(m => !before.has(m.id)
      && (channelFeed
        ? (m.createdAt?.toMillis?.() ?? 0) > previousLast
        : (m.createdAt?.toMillis?.() ?? 0) < previousLast));
    const box = $("messages");
    const atEdge = !messages.length || (channelFeed
      ? box.scrollTop < 80
      : box.scrollHeight - box.scrollTop - box.clientHeight < 80);
    recentSentMessages = incoming;
    refreshVisibleMessages();
    renderMessages();
    markChatRead(id);
    if (atEdge && !backdated) {
      if (channelFeed) box.scrollTop = 0;
      else scrollDown();
    }
  }, e => { if (subscribedTo === id) fail(e); });
}
function openChat(id) {
  if (current !== id) {
    unsubscribe();
    current = id;
    resetContext();
    $("text").value = $("search").value = "";
    $("search").hidden = true;
    $("as").value = "";
  }
  $("app").classList.add("open");
  render();
  // Отмечаем чат прочитанным сразу при открытии, не дожидаясь нового сообщения.
  markChatRead(id);
}
function closeChat() {
  unsubscribe();
  current = null;
  $("app").classList.remove("open");
  $("title").textContent = "Выберите чат";
  $("subtitle").textContent = "";
  for (const id of ["searchBtn", "infoBtn", "moreBtn", "join", "composer", "search"]) $(id).hidden = true;
  $("moreMenu").hidden = true;
  render();
}
async function openDirect(otherKey, isChar) {
  const members = isChar ? [me.uid] : [me.uid, otherKey].sort();
  const id = isChar ? `${me.uid}_${otherKey}` : members.join("_");
  if (!mine.some(c => c.id === id)) {
    // merge не затирает уже существующую историю, закрепления и прочие поля чата,
    // если список mine ещё не успел обновиться после входа.
    await setDoc(doc(db, "chats", id), {
      type: "direct", name: "", members,
      chars: isChar ? [otherKey] : [],
      admins: [], updatedAt: serverTimestamp()
    }, { merge: true });
  }
  // Если пользователь сам открыл удалённый ранее диалог, снова показываем его в списке.
  await updateDoc(doc(db, "chats", id), { [`deletedBy.${me.uid}`]: deleteField() }).catch(() => {});
  openChat(id);
}
const scrollDown = () => $("messages").scrollTop = $("messages").scrollHeight;
$("messages").addEventListener("scroll", async () => {
  const channelFeed = chat()?.type === "channel";
  const boxAtEdge = channelFeed
    ? $("messages").scrollHeight - $("messages").scrollTop - $("messages").clientHeight < 80
    : $("messages").scrollTop < 80;
  if (!boxAtEdge || loadingOlder || !hasMoreMessages || !oldestMessageDoc || !subscribedTo) return;
  const chatId = subscribedTo, box = $("messages");
  loadingOlder = true;
  const oldHeight = box.scrollHeight;
  const oldTop = box.scrollTop;
  try {
    const page = await getDocs(query(collection(db, "chats", chatId, "messages"),
      orderBy("createdAt"), endBefore(oldestMessageDoc), limitToLast(100)));
    if (subscribedTo !== chatId) return;
    if (!page.docs.length) { hasMoreMessages = false; return; }
    const older = docsOf(page);
    olderMessages = [...older, ...olderMessages.filter(m => !older.some(x => x.id === m.id))];
    oldestMessageDoc = page.docs[0];
    hasMoreMessages = page.docs.length === 100;
    refreshVisibleMessages();
    renderMessages();
    box.scrollTop = box.scrollHeight - oldHeight + oldTop;
  } catch (e) { fail(e); }
  finally { loadingOlder = false; }
});
$("back").onclick = () => $("app").classList.remove("open");
$("join").onclick = run(() => updateDoc(doc(db, "chats", current), { members: [...chat().members, me.uid] }));

// ---------- сообщения ----------
const msgRef = id => doc(db, "chats", current, "messages", id);

function dayLabel(date) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diff = Math.round((today - day) / 86400000);
  if (diff === 0) return "Сегодня";
  if (diff === 1) return "Вчера";
  return date.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

const inlineCommentStops = new Map();
function clearInlineCommentListeners() {
  for (const stop of inlineCommentStops.values()) stop();
  inlineCommentStops.clear();
}
function inlineComments(c, m) {
  const path = ["chats", c.id, "messages", m.id, "comments"];
  const wrap = h("div", { className: "channel-comments", onclick: e => e.stopPropagation() });
  const list = h("div", { className: "comments-list" });
  let selectedPersona = "";
  const who = h("button", {type:"button",className:"comment-persona-trigger",textContent:"↔ Комментарий от себя"});
  const personaMenu = h("div", {className:"comment-persona-menu",hidden:true});
  const personaOptions = [["","От себя"], ...myChars().map(([id,x])=>[id,x.name])];
  const drawPersonaMenu = () => personaMenu.replaceChildren(...personaOptions.map(([id,name])=>{
    const row=h("button",{type:"button",className:"comment-persona-option"+(selectedPersona===id?" selected":""),onclick:()=>{
      selectedPersona=id;who.textContent="↔ "+(id?name:"Комментарий от себя");personaMenu.hidden=true;drawPersonaMenu();
    }},avatar(id?chars[id]?.avatar:"",name),h("span",{},name),selectedPersona===id?h("span",{className:"persona-check"},"✓"):null);
    return row;
  }));
  drawPersonaMenu();
  who.onclick=()=>{personaMenu.hidden=!personaMenu.hidden;};
  const input = h("input", { placeholder: "Написать комментарий…", maxLength: 1000 });
  const send = btn("➤", run(async () => {
    const value = input.value.trim();
    if (!value) return;
    input.value = "";
    await addDoc(collection(db, ...path), { uid: me.uid, persona: selectedPersona, text: value, createdAt: serverTimestamp() });
  }), "comment-send");
  input.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); send.click(); } });
  wrap.append(h("div", { className: "comments-heading" }, "Комментарии"), list,
    h("div", { className: "comment-compose" }, h("div",{className:"comment-persona-wrap"},who,personaMenu), input, send));
  const stop = onSnapshot(query(collection(db, ...path), orderBy("createdAt")), snap => {
    list.replaceChildren(...docsOf(snap).map(comment => h("div", { className: "comment-item" },
      h("span", {}, h("b", {}, authorName(comment) + ": "), comment.text),
      (comment.uid === me.uid || isAdmin(c)) && btn("×", run(() => deleteDoc(doc(db, ...path, comment.id))), "ghost comment-delete"))));
    if (!snap.docs.length) list.append(h("span", { className: "comments-empty" }, "Комментариев пока нет"));
  }, fail);
  inlineCommentStops.set(m.id, stop);
  return wrap;
}

function channelComposer(c) {
  if(!isAdmin(c)) return h("div",{className:"channel-composer-locked"},"Публиковать могут администраторы канала");
  const area=h("textarea",{placeholder:"О чём расскажем сегодня?",maxLength:4000,rows:5});
  let pollDraft = null;
  const photo=btn("▧  Фото",()=>{asPhoto=true;$("file").accept="image/*";$("file").click();},"channel-tool");
  const file=btn("♧  Файл",()=>{asPhoto=false;$("file").accept="";$("file").click();},"channel-tool");
  const poll=btn("▥  Добавить опрос",()=>{
    const question=h("input",{placeholder:"Вопрос опроса",maxLength:200});
    const options=[1,2,3,4,5].map(i=>h("input",{placeholder:"Вариант "+i,maxLength:100}));
    modal("Опрос к публикации",question,...options,
      btn("Добавить к посту",()=>{
        const values=options.map(x=>x.value.trim()).filter(Boolean);
        if(!question.value.trim()||values.length<2)return alert("Укажите вопрос и минимум два варианта");
        pollDraft={question:question.value.trim(),options:values};
        poll.textContent="▥ Опрос добавлен ("+values.length+" вариантов)";
        dlg.close();
      }),
      pollDraft&&btn("Убрать опрос",()=>{pollDraft=null;poll.textContent="▥ Добавить опрос";dlg.close();},"ghost"));
  },"channel-tool");
  const dateTime=btn("🕒 Дата и время",openCustomMessageTimePicker,"channel-tool");
  dateTime.dataset.channelTime = "1";
  const publish=btn("Опубликовать  ➤",run(async()=>{
    const text=area.value.trim();if(!text)return alert("Напишите текст публикации");
    const payload=pollDraft
      ? {kind:"poll",text,pollQuestion:pollDraft.question,options:pollDraft.options}
      : {text};
    await sendMessage(c.id,payload);
    area.value="";
    pollDraft=null;
    poll.textContent="▥ Добавить опрос";
  }),"channel-publish");
  return h("div",{className:"channel-create-card"},
    h("div",{className:"channel-create-title"},h("b",{},"Новая публикация"),h("span",{},"редактор")),
    area,h("div",{className:"channel-create-tools"},photo,file,poll,dateTime),publish);
}

function renderMessages() {
  const c = me && chat();
  clearInlineCommentListeners();
  if (!c || subscribedTo !== c.id) return;
  const q = $("search").hidden ? "" : $("search").value.trim().toLowerCase();
  const list = q ? messages.filter(m => [m.text, m.fileName, authorName(m), ...(m.options || [])].join(" ").toLowerCase().includes(q)) : messages;
  const rendered = [];
  if(c.type==="channel") rendered.push(channelComposer(c),h("div",{className:"channel-feed-heading"},h("b",{},"Публикации"),h("span",{},messages.length+" постов")));
  let previousDay = "";
  for (const m of list) {
    const date = (m.displayAt || m.createdAt)?.toDate?.();
    if (date) {
      const key = [date.getFullYear(), date.getMonth(), date.getDate()].join("-");
      if (key !== previousDay) {
        rendered.push(h("div", { className: "date-divider" }, h("span", {}, dayLabel(date))));
        previousDay = key;
      }
    }
    rendered.push(bubble(c, m));
  }
  $("messages").replaceChildren(...rendered);
  if (q && !list.length) $("messages").append(h("p", {}, "Ничего не найдено"));

  const pins = (c.pinned || []).map(id => messages.find(m => m.id === id)).filter(Boolean);
  $("pinned").hidden = !pins.length;
  $("pinned").replaceChildren(...pins.map(m => h("div", { onclick: () => jump(m.id) }, "📌 " + preview(m))));
}
function jump(id) {
  $("search").hidden = true;
  renderMessages();
  const node = document.querySelector(`[data-id="${CSS.escape(id)}"]`);
  node?.scrollIntoView({ block: "center" });
  node?.classList.add("flash");
  setTimeout(() => node?.classList.remove("flash"), 1500);
}
$("searchBtn").onclick = () => { $("search").hidden = !$("search").hidden; $("search").value = ""; renderMessages(); $("search").focus(); };
let searchRun = 0;
$("search").oninput = async () => {
  const runId = ++searchRun;
  renderMessages();
  if (!$("search").value.trim() || !current || historyLoadedFor === current) return;
  try {
    $("search").placeholder = "Загружаю историю для поиска…";
    await loadEntireHistory(current);
    if (runId === searchRun) {
      $("search").placeholder = "Поиск по переписке";
      renderMessages();
    }
  } catch (e) {
    $("search").placeholder = "Не удалось загрузить историю";
    fail(e);
  }
};

function content(m) {
  const kind = kindOf(m), data = dataOf(m);
  if (kind === "photo") return isImage(data) && h("div", { className: "photo-message" }, h("img", { className: "photo", src: data }), m.text ? h("p", { className: "photo-caption" }, m.text) : null);
  if (kind === "video") return typeof data === "string" && data.startsWith("data:video/") && h("video", { className: "video", src: data, controls: true, preload: "metadata" });
  if (kind === "file") return data.startsWith("data:") && h("a", { href: data, download: m.fileName, onclick: e => e.stopPropagation() }, "📄 " + m.fileName);
  if (kind === "voice") return h("div", { className: "voice" }, "▶️", h("i", {}, "▁▃▅▂▆▇▃▅▂▄▁"), `0:${String(m.duration || 5).padStart(2, "0")}`);
  if (kind === "poll") {
    const votes = m.votes || {}, total = Object.keys(votes).length;
    const question = m.pollQuestion || m.text;
    return h("div", {}, m.pollQuestion && m.text ? h("p", {}, m.text) : null,
      h("b", {}, "📊 " + question), (m.options || []).map((text, i) => {
      const n = Object.values(votes).filter(v => v === i).length;
      return btn(`${votes[me.uid] === i ? "✔ " : ""}${text} — ${total ? Math.round(n / total * 100) : 0}% (${n})`,
        run(async e => { e.stopPropagation(); await updateDoc(msgRef(m.id), { [`votes.${me.uid}`]: votes[me.uid] === i ? deleteField() : i }); }), "option");
    }), h("small", {}, `голосов: ${total}`));
  }
  return h("span", {}, m.text);
}

function bubble(c, m) {
  const own = m.uid === me.uid && !(c.type === "direct" && m.persona);
  const quoted = m.replyTo && messages.find(x => x.id === m.replyTo);
  const reactions = Object.values(m.reactions || {});
  const reactionLimit = c.type === "channel" ? Math.max(0, Math.min(6, Number(c.reactionLimit ?? 6))) : 6;
  const reactionGroups = [...new Set([...reactions, ...Object.keys(m.reactionBoost || {})])].slice(0, reactionLimit);
  if (c.type === "channel" && c.showViews !== false && !m.viewsBy?.[me.uid]) {
    updateDoc(doc(db, "chats", c.id, "messages", m.id), { [`viewsBy.${me.uid}`]: true }).catch(e => {
      if (e.code !== "permission-denied") console.warn("Не удалось отметить просмотр публикации", e);
    });
  }
  const div = h("article", { className: c.type === "channel" ? "msg channel-post" : (own ? "msg mine" : "msg"), onclick: () => menu(m) },
    c.type === "channel" && h("div",{className:"channel-post-author"},avatar(c.avatar,c.name),h("div",{},h("b",{},c.name),h("small",{},((m.displayAt||m.createdAt)?.toDate?.().toLocaleDateString("ru-RU",{day:"numeric",month:"long"})||"")+" · публикация"))),
    c.type !== "channel" && (!own || m.persona) && h("strong", {}, authorName(m)),
    m.replyTo && h("div", { className: "quote", onclick: e => { e.stopPropagation(); jump(m.replyTo); } },
      quoted ? `${authorName(quoted)}: ${preview(quoted).slice(0, 80)}` : "Сообщение недоступно"),
    h("div", { className: "post-text" }, content(m)),
    h("div", { className: "post-meta-row" },
      h("div", { className: "post-reactions" }, reactionGroups.map(r => btn(`${r} ${reactions.filter(x => x === r).length + Number(m.reactionBoost?.[r] || 0)}`, e => { e.stopPropagation(); react(m, r); }))),
      c.type === "channel" && c.showViews !== false && h("span", { className: "post-views", title: "Просмотры" }, "◉ ", String(Object.keys(m.viewsBy || {}).length + Number(m.viewsBoost || 0)))),
    c.type === "channel" && inlineComments(c, m),
    h("small", {}, (m.edited ? "изменено · " : "") + ((m.displayAt || m.createdAt)?.toDate?.().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) || "") + messageReceipt(c, m)));
  div.dataset.id = m.id;
  return div;
}

const react = run((m, emoji) => updateDoc(msgRef(m.id), { [`reactions.${me.uid}`]: m.reactions?.[me.uid] === emoji ? deleteField() : emoji }));

function menu(m) {
  const c = chat(), canWrite = !$("composer").hidden, pinned = (c.pinned || []).includes(m.id);
  const act = fn => run(async () => { dlg.close(); await fn(); });
  const controls = [];
  if (c.type === "channel" && isAdmin(c)) {
    const viewsAmount = h("input", { type:"number", min:"1", max:"1000000", value:"100" });
    const emoji = h("select", {}, EMOJI.map(e => new Option(e, e)));
    const reactionAmount = h("input", { type:"number", min:"1", max:"1000000", value:"10" });
    controls.push(h("div", { className:"boost-panel" },
      h("b", {}, "Накрутка статистики"),
      h("label", {}, "Количество просмотров", viewsAmount),
      btn("Добавить просмотры", act(async () => { const n=Math.max(1,Math.min(1000000,Math.floor(Number(viewsAmount.value)||0))); await updateDoc(msgRef(m.id), { viewsBoost:Number(m.viewsBoost||0)+n }); })),
      h("label", {}, "Реакция", emoji),
      h("label", {}, "Количество", reactionAmount),
      btn("Добавить реакции", act(async () => { const n=Math.max(1,Math.min(1000000,Math.floor(Number(reactionAmount.value)||0))); const key=emoji.value; const data={}; data["reactionBoost."+key]=Number(m.reactionBoost?.[key]||0)+n; await updateDoc(msgRef(m.id),data); }))));
  }
  modal(preview(m).slice(0, 60),
    h("div", { className: "row" }, EMOJI.map(e => btn(e, act(() => react(m, e)), "ghost"))),
    ...controls,
    canWrite && btn("↩ Ответить", act(() => setContext("reply", m))),
    (c.type === "direct" || isAdmin(c)) && btn(pinned ? "Открепить" : "📌 Закрепить",
      act(() => updateDoc(doc(db, "chats", c.id), { pinned: pinned ? c.pinned.filter(x => x !== m.id) : [...(c.pinned || []), m.id] }))),
    m.uid === me.uid && kindOf(m) === "text" && btn("✏ Редактировать", act(() => setContext("edit", m))),
    (m.uid === me.uid || isAdmin(c)) && btn("🗑 Удалить для всех", act(async () => { if (confirm("Удалить сообщение?")) await deleteDoc(msgRef(m.id)); })));
}

function setContext(type, m) {
  resetContext();
  if (type === "reply") reply = m.id; else { editing = m.id; $("text").value = m.text; }
  $("context").hidden = false;
  $("context").firstElementChild.textContent = (type === "reply" ? "Ответ: " : "Редактирование: ") + preview(m).slice(0, 50);
  $("text").focus();
}
function resetContext() {
  if (editing) $("text").value = "";
  reply = editing = null;
  $("context").hidden = true;
}
$("context").lastElementChild.onclick = resetContext;

let customMessageTime = null;
function updateCustomTimeLabels() {
  const active = !!customMessageTime;
  $("timeBtn").textContent = active ? "🎤✓" : "🎤";
  $("timeBtn").title = active
    ? "Для следующего сообщения задано время: " + customMessageTime.toLocaleString("ru-RU")
    : "Изменить дату и время";
  document.querySelectorAll("[data-channel-time]").forEach(button => {
    button.textContent = active ? "🕒 " + customMessageTime.toLocaleString("ru-RU") : "🕒 Дата и время";
    button.classList.toggle("is-active", active);
  });
}
function openCustomMessageTimePicker() {
  const now = customMessageTime || new Date();
  const date = h("input", { type: "date", value: new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0,10) });
  const time = h("input", { type: "time", value: now.toTimeString().slice(0,5) });
  modal("Дата и время публикации",
    h("p", {}, "Можно указать прошлую дату и время. Публикация будет отображаться в ленте согласно выбранной дате."),
    h("div", { className: "time-editor" }, h("label", {}, "Дата", date), h("label", {}, "Время", time)),
    btn("Применить", () => {
      if (!date.value || !time.value) return alert("Выберите дату и время");
      customMessageTime = new Date(date.value + "T" + time.value);
      dlg.close();
      updateCustomTimeLabels();
    }),
    btn("Сбросить", () => {
      customMessageTime = null;
      dlg.close();
      updateCustomTimeLabels();
    }, "ghost"));
}
$("timeBtn").onclick = openCustomMessageTimePicker;

async function sendMessage(chatId, data) {
  const selectedTime = customMessageTime ? Timestamp.fromDate(customMessageTime) : null;
  const message = { uid: me.uid, persona: $("as").value, kind: "text", text: "", ...data,
    // createdAt отвечает за место сообщения в истории; sentAt хранит фактическое время отправки.
    createdAt: data.createdAt || selectedTime || serverTimestamp(),
    sentAt: serverTimestamp() };
  customMessageTime = null;
  updateCustomTimeLabels();
  if (reply) message.replyTo = reply;
  resetContext();
  const added = await addDoc(collection(db, "chats", chatId, "messages"), message);
  const lastText = preview({ ...message, kind: message.kind || "text" }).slice(0, 180);
  await updateDoc(doc(db, "chats", chatId), {
    updatedAt: serverTimestamp(),
    lastMessage: lastText,
    lastMessageKind: message.kind || "text",
    lastMessageAt: serverTimestamp(),
    lastMessageSender: me.uid,
    lastMessagePersona: message.persona || "",
    lastMessageId: added.id,
    [`readBy.${me.uid}`]: serverTimestamp()
  });
}
$("send").onsubmit = run(async e => {
  e.preventDefault();
  const text = $("text").value.trim();
  if (!text || !current) return;
  $("text").value = "";
  if (editing) {
    const id = editing;
    resetContext();
    await updateDoc(msgRef(id), { text, edited: true });
    const c = chat();
    if (c?.lastMessageId === id) {
      await updateDoc(doc(db, "chats", c.id), { lastMessage: text.slice(0, 180), updatedAt: serverTimestamp() });
    }
  } else await sendMessage(current, { text });
});

// ---------- вложения и опросы ----------
let asPhoto = false;
$("attach").onclick = () => {
  const choose = photo => () => { asPhoto = photo; $("file").accept = photo ? "image/*" : ""; dlg.close(); $("file").click(); };
  modal("Прикрепить",
    btn("📷 Фото", choose(true)),
    btn("📄 Файл / 📹 Видео (до 700 КБ)", choose(false)),
    btn("🎤 Голосовое (имитация)", run(async () => { dlg.close(); await sendMessage(current, { kind: "voice", duration: 3 + Math.floor(Math.random() * 27) }); })),
    chat().type === "group" && btn("📊 Опрос", pollForm));
};
$("file").onchange = run(async e => {
  const file = e.target.files[0], id = current;
  e.target.value = "";
  if (!file || !id) return;
  if (asPhoto) {
    const data = await compress(file);
    const caption = h("textarea", { className: "photo-caption-input", placeholder: "Добавить подпись к фото…", rows: 3, maxLength: 2000 });
    const previewImage = h("img", { className: "photo-caption-preview", src: data });
    modal("Отправить фото", previewImage, caption,
      btn("Отправить фото", run(async () => {
        const text = caption.value.trim();
        dlg.close();
        await sendMessage(id, { kind: "photo", data, text });
      })),
      btn("Отправить без текста", run(async () => {
        dlg.close();
        await sendMessage(id, { kind: "photo", data, text: "" });
      }), "ghost"));
    return;
  }
  if (file.size > 700000) return alert("Файл больше 700 КБ. Выберите поменьше.");
  const data = await readFile(file);
  if (file.type.startsWith("video/")) await sendMessage(id, { kind: "video", data, fileName: file.name.slice(0, 120) });
  else await sendMessage(id, { kind: "file", data, fileName: file.name.slice(0, 120) });
});
function pollForm() {
  const question = h("input", { placeholder: "Вопрос", maxLength: 200 });
  const options = [1, 2, 3, 4, 5].map(i => h("input", { placeholder: `Вариант ${i}`, maxLength: 100 }));
  modal("Новый опрос", question, options, btn("Отправить", run(async () => {
    const list = options.map(o => o.value.trim()).filter(Boolean);
    if (!question.value.trim() || list.length < 2) return alert("Нужен вопрос и минимум два варианта");
    dlg.close();
    await sendMessage(current, { kind: "poll", text: question.value.trim(), options: list });
  })));
}

// Комментарии отображаются непосредственно под публикацией в ленте канала.

// ---------- авторский уголок: вселенные, персонажи, переписки и произведения ----------
function leaveAuthorPage() {
  authorMode = false;
  $("section").classList.remove("author-mode");
  $("authorPage").hidden = true;
  $("app").classList.remove("open");
  chatFilter = "all";
  $("chatFilters").querySelectorAll("button").forEach(b => b.classList.toggle("selected", b.dataset.filter === "all"));
  render();
}
function showAuthorPage() {
  authorMode = true;
  $("section").classList.add("author-mode");
  $("authorPage").hidden = false;
  $("app").classList.add("open");
  renderAuthorPage();
}
function selectUniverse(id) {
  selectedUniverseId = id;
  selectedUniverseCategory = "Все";
  saveLastLocation();
  stopUniverseItems?.(); stopUniverseItems = null;
  universeItems = [];
  if (id) {
    stopUniverseItems = onSnapshot(
      query(collection(db, "universeItems"), where("universeId", "==", id), where("owner", "==", me.uid)),
      snap => { universeItems = docsOf(snap).sort((a,b) => (b.updatedAt?.seconds || 0) - (a.updatedAt?.seconds || 0)); if (suppressAuthorSnapshotRender) suppressAuthorSnapshotRender = false; else renderAuthorPage(); },
      fail
    );
  }
  renderAuthorPage();
}

function pItems(cat){return universeItems.filter(x=>x.category===cat);}
function editProjectLocation(item){
 const categories=["Здание","Город","Природа","Заведение","Улица","Помещение","Другое"];
 const types=["Жилое","Общественное","Коммерческое","Учебное","Другое"];
 const title=h("input",{value:item?.title||"",placeholder:"Например, жилой дом",maxLength:90});
 const category=h("select",{},...categories.map(x=>new Option(x,x)));
 const type=h("select",{},...types.map(x=>new Option(x,x)));
 category.value=item?.locationCategory||"Здание";type.value=item?.locationType||"Жилое";
 const short=h("input",{value:item?.description||"",placeholder:"Несколько слов о месте…",maxLength:240});
 const details=h("textarea",{value:item?.content||"",placeholder:"История места, внешний вид, атмосфера, особенности…",rows:5,maxLength:12000});
 const country=h("input",{value:item?.country||"",placeholder:"Страна",maxLength:100});
 const city=h("input",{value:item?.city||"",placeholder:"Город или регион",maxLength:120});
 const address=h("input",{value:item?.address||"",placeholder:"Улица, район, ориентир…",maxLength:240});
 const parent=h("select",{},new Option("Нет родительской локации",""),...pItems("Локация").filter(x=>x.id!==item?.id).map(x=>new Option(x.title,x.id)));
 parent.value=item?.parentLocationId||"";
 const hashtag=h("input",{value:item?.hashtag||"",placeholder:"#СтарыйДом",maxLength:40});
 const alternatives=h("input",{value:(item?.alternativeNames||[]).join(", "),placeholder:"особняк, дом на окраине"});
 const authorNotes=h("textarea",{value:item?.authorNotes||"",placeholder:"Заметки видны только автору. Не отображаются в тексте произведения.",rows:4,maxLength:6000});
 const characters=pItems("Персонаж");
 const selectedRoles=new Map((item?.locationCharacters||[]).map(x=>[x.characterId,x.role||"Посетитель"]));
 const peopleBox=h("div",{className:"project-location-people"});
 const roleOptions=["Житель","Владелец","Работник","Посетитель","Другое"];
 characters.forEach(person=>{
  const check=h("input",{type:"checkbox",value:person.id,checked:selectedRoles.has(person.id)});
  const role=h("select",{},...roleOptions.map(x=>new Option(x,x)));
  role.value=selectedRoles.get(person.id)||"Посетитель";
  const row=h("div",{className:"project-location-person-row"},check,h("b",{},person.title),role);
  peopleBox.append(row);
 });
 const chapters=pItems("Глава");
 const matches=()=>chapters.map(ch=>{
  const hay=String(ch.content||"").toLocaleLowerCase("ru");
  const tags=[hashtag.value,...alternatives.value.split(",").map(x=>x.trim()).filter(Boolean)].filter(Boolean);
  const hits=tags.flatMap(tag=>{const needle=tag.toLocaleLowerCase("ru");let pos=0,out=[];while(needle&&((pos=hay.indexOf(needle,pos))!==-1)){out.push(pos);pos+=needle.length;}return out;});
  return {chapter:ch,count:hits.length,term:tags.find(tag=>hay.includes(tag.toLocaleLowerCase("ru")))||"",first:hits.length?hay.slice(Math.max(0,hits[0]-90),Math.min(hay.length,hits[0]+180)):""};
 }).filter(x=>x.count);
 const coverInput=picker(),galleryInput=picker();galleryInput.multiple=true;
 const coverPreview=h("div",{className:"project-location-cover-preview"});
 if(item?.cover)coverPreview.append(h("img",{src:item.cover,alt:"Обложка локации"}));
 const galleryBox=h("div",{className:"project-location-gallery"});
 let galleryItems=[...(item?.gallery||[])];
 const renderLocationGallery=()=>{galleryBox.replaceChildren(...galleryItems.map((src,index)=>h("figure",{className:"project-location-gallery-item"},h("img",{src,alt:"Материал локации"}),btn("×",()=>{galleryItems.splice(index,1);renderLocationGallery();},"ghost"))));};
 renderLocationGallery();
 const refs=h("textarea",{value:(item?.references||[]).join("\n"),placeholder:"Вставьте ссылки на изображения или другие материалы…",rows:3});
 const mainPanel=h("div",{className:"project-location-tab-panel"});
 const characterPanel=h("div",{className:"project-location-tab-panel"});
 const plotPanel=h("div",{className:"project-location-tab-panel"});
 const materialPanel=h("div",{className:"project-location-tab-panel"});
 mainPanel.append(h("h4",{},"Основная информация"),h("label",{},"Название локации *",title),h("div",{className:"project-location-two"},h("label",{},"Категория",category),h("label",{},"Тип",type)),h("label",{},"Краткое описание",short),h("label",{},"Подробное описание",details),h("h4",{},"Расположение"),h("label",{},"Страна",country),h("label",{},"Город / регион",city),h("label",{},"Адрес или ориентир",address),h("label",{},"Родительская локация",parent),h("small",{className:"project-form-hint"},"Для вложенных мест: комната внутри квартиры, этаж внутри здания и т. д."));
 characterPanel.append(h("h4",{},"Связанные персонажи"),h("p",{className:"project-form-hint"},"Выберите персонажей, которые связаны с этой локацией, и укажите их роль."),peopleBox);
 const mentionList=h("div",{className:"project-location-mentions"});
 const refreshMentions=()=>{mentionList.replaceChildren();const found=matches();mentionList.append(h("div",{className:"project-location-mentions-head"},h("b",{},"Упоминания в главах"),h("small",{},found.length+" глав · "+found.reduce((n,x)=>n+x.count,0)+" фрагментов")));if(!found.length)mentionList.append(h("p",{},"Совпадений пока нет. Упоминания ищутся по хештегу и альтернативным названиям."));found.forEach(({chapter,count,first,term})=>mentionList.append(h("article",{className:"project-location-mention"},h("b",{},chapter.title),h("small",{},count+" совпадений"),h("p",{},first.replace(/\s+/g," ").trim()),btn("Перейти к отрывку",()=>{pendingLocationSearch={chapterId:chapter.id,term};selectedUniverseCategory="Сюжет";selectedChapterId=chapter.id;dlg.close();renderAuthorPage();},"ghost"))));};
 const plotTag=h("div",{className:"project-location-system-tag"},h("small",{},"СИСТЕМНЫЙ ХЕШТЕГ ЛОКАЦИИ"),h("b",{},hashtag.value||"#хештег_локации"),h("p",{},"Уникальная метка автоматически ищется в тексте глав проекта."));
 const refreshTag=()=>{plotTag.querySelector("b").textContent=hashtag.value||"#хештег_локации";refreshMentions();};
 hashtag.addEventListener("input",refreshTag);alternatives.addEventListener("input",refreshMentions);
 plotPanel.append(plotTag,h("label",{},"Уникальный хештег",hashtag),h("label",{},"Альтернативные названия",alternatives),mentionList,h("label",{},"Заметки автора",authorNotes),h("small",{className:"project-form-hint"},"Заметки видны только автору и не вставляются в главы."));
 const coverActions=btn("Загрузить обложку",async()=>{if(!coverInput.files[0])return alert("Выбери изображение");try{const image=await compress(coverInput.files[0],1100,100000);coverPreview.replaceChildren(h("img",{src:image,alt:"Обложка"}));coverPreview.dataset.newImage=image;}catch(e){fail(e);}});
 const galleryActions=btn("Добавить файлы",async()=>{if(!galleryInput.files.length)return alert("Выбери изображения");try{for(const file of [...galleryInput.files]){if(galleryItems.length>=10)break;galleryItems.push(await compress(file,1000,45000));}renderLocationGallery();galleryInput.value="";}catch(e){fail(e);}});
 materialPanel.append(h("h4",{},"Визуальные материалы"),h("section",{className:"project-location-upload"},h("b",{},"Обложка локации"),coverPreview,coverInput,coverActions),h("h4",{},"Галерея"),h("section",{className:"project-location-upload"},galleryBox,galleryInput,galleryActions),h("label",{},"Ссылки на референсы",refs));
 const tabs=[["Основное",mainPanel],["Персонажи",characterPanel],["Сюжет",plotPanel],["Материалы",materialPanel]];
 const tabBar=h("div",{className:"project-location-tabs"}),body=h("div",{className:"project-location-editor-body"});
 const showTab=name=>{body.replaceChildren(tabs.find(x=>x[0]===name)[1]);tabBar.querySelectorAll("button").forEach(b=>b.classList.toggle("selected",b.textContent===name));};
 tabs.forEach(([name])=>tabBar.append(btn(name,()=>showTab(name),name==="Основное"?"selected":"ghost")));
 const status=h("span",{className:"project-location-draft"},"Черновик");
 const save=btn("Сохранить локацию",run(async()=>{
  if(!title.value.trim())return alert("Укажи название локации");
  const tag=hashtag.value.trim().replace(/^#/,"").replace(/[^\p{L}\p{N}_-]+/gu,"_").toLowerCase();
  if(tag&&pItems("Локация").some(x=>x.id!==item?.id&&(x.hashtag||"").trim().replace(/^#/,"").toLowerCase()===tag))return alert("Такой хештег уже используется в этом проекте");
  try{
  const roles=[...peopleBox.children].filter(row=>row.querySelector('input[type="checkbox"]').checked).map(row=>({characterId:row.querySelector("input").value||characters.find(p=>p.title===row.querySelector("b").textContent)?.id,role:row.querySelector("select").value})).filter(x=>x.characterId);
  const gallery=galleryItems.slice(0,10);
  const data={owner:me.uid,universeId:selectedUniverseId,type:"work",category:"Локация",title:title.value.trim(),description:short.value.trim(),content:details.value.trim(),locationCategory:category.value,locationType:type.value,country:country.value.trim(),city:city.value.trim(),address:address.value.trim(),parentLocationId:parent.value||"",hashtag:tag?"#"+tag:"",alternativeNames:alternatives.value.split(",").map(x=>x.trim()).filter(Boolean),authorNotes:authorNotes.value.trim(),locationCharacters:roles,cover:coverPreview.dataset.newImage||item?.cover||"",gallery,references:refs.value.split(/\n/).map(x=>x.trim()).filter(Boolean),chapterIds:matches().map(x=>x.chapter.id),updatedAt:serverTimestamp()};
  if(item)await updateDoc(doc(db,"universeItems",item.id),data);else await addDoc(collection(db,"universeItems"),{...data,createdAt:serverTimestamp()});
  dlg.close();
  }catch(e){fail(e);}
 }));
 const footer=h("div",{className:"project-location-editor-footer"},btn("К началу",()=>showTab("Основное"),"ghost"),save);
 modal(item?"Редактировать локацию":"Новая локация",h("div",{className:"project-location-editor"},h("header",{className:"project-location-editor-head"},h("div",{},h("b",{},item?.title||"Новая локация"),h("small",{},"Настройки объекта проекта")),status),tabBar,body,footer));
 showTab("Основное");refreshMentions();
}
function characterRelationBetween(firstId,secondId){
 const pair=[firstId,secondId].sort();
 const saved=pItems("Связь").find(r=>[r.firstCharacter,r.secondCharacter].sort().join("::")===pair.join("::"));
 if(saved)return {...saved,firstType:saved.firstType||saved.relationType||"Знакомство",secondType:saved.mutual===false?"":(saved.secondType||saved.relationType||"Знакомство")};
 const first=pItems("Персонаж").find(p=>p.id===firstId),second=pItems("Персонаж").find(p=>p.id===secondId);
 const old=(first?.characterRelations||[]).find(r=>r.characterId===secondId);
 const reverse=(second?.characterRelations||[]).find(r=>r.characterId===firstId);
 if(!old&&!reverse)return null;
 return {id:"legacy:"+pair.join("::"),firstCharacter:firstId,secondCharacter:secondId,firstType:old?.type||"",secondType:reverse?.type||"",firstNotes:old?.notes||"",secondNotes:reverse?.notes||"",description:"",legacy:true};
}
const CHARACTER_RELATION_TYPES=["Знакомство","Дружба","Близкая дружба","Лучшие друзья","Родственники","Романтические отношения","Бывшие партнёры","Симпатия","Соперничество","Конфликт","Неприязнь","Сложные отношения","Коллеги","Наставник и ученик","Нейтральные отношения","Другое"];
function openCharacterRelationEditor(firstId,secondId){
 if(!firstId||!secondId||firstId===secondId)return;
 const people=pItems("Персонаж"),first=people.find(p=>p.id===firstId),second=people.find(p=>p.id===secondId);
 if(!first||!second)return;
 const old=characterRelationBetween(firstId,secondId),isReverse=old&&old.firstCharacter!==firstId;
 const firstType=h("select",{},...CHARACTER_RELATION_TYPES.map(v=>new Option(v,v)));
 const secondType=h("select",{},...CHARACTER_RELATION_TYPES.map(v=>new Option(v,v)));
 const mutual=h("input",{type:"checkbox",checked:old?old.mutual!==false&&!!(old.secondType||old.relationType):true});
 const secondSide=h("section",{className:"character-relation-second-side"});
 const firstNotes=h("textarea",{rows:3,placeholder:"Как "+(chars[first.characterId]?.name||first.title)+" воспринимает отношения…"});
 const secondNotes=h("textarea",{rows:3,placeholder:"Как "+(chars[second.characterId]?.name||second.title)+" воспринимает отношения…"});
 const shared=h("textarea",{rows:3,placeholder:"Общие заметки о связи, история знакомства и важные детали…"});
 let historyEntries=[...(old?.history||[])];
 const historyDate=h("input",{type:"date",value:new Date().toISOString().slice(0,10)});
 const historyTitle=h("input",{placeholder:"Например: познакомились, поссорились, помирились",maxLength:120});
 const historyNote=h("textarea",{rows:2,placeholder:"Что произошло и как изменились отношения?"});
 const historyList=h("div",{className:"character-relation-history-list"});
 const drawHistory=()=>{historyList.replaceChildren();if(!historyEntries.length){historyList.append(h("small",{},"История отношений пока пуста."));return;}historyEntries.forEach((entry,index)=>historyList.append(h("article",{className:"character-relation-history-item"},h("div",{},h("b",{},entry.title||"Изменение отношений"),h("small",{},entry.date||"Дата не указана")),entry.note?h("p",{},entry.note):null,btn("×",()=>{historyEntries.splice(index,1);drawHistory();},"ghost"))));};
 const addHistory=btn("＋ Добавить этап",()=>{if(!historyTitle.value.trim())return alert("Добавь название этапа");historyEntries.push({id:"rel-history-"+Date.now(),date:historyDate.value,title:historyTitle.value.trim(),note:historyNote.value.trim(),firstType:firstType.value,secondType:secondType.value});historyTitle.value="";historyNote.value="";drawHistory();},"ghost");
 drawHistory();
 const historyPanel=h("section",{className:"character-relation-history"},h("h4",{},"История отношений"),h("p",{className:"project-form-hint"},"Фиксируй важные изменения: знакомство, сближение, конфликт, расставание или примирение."),historyList,h("label",{},"Дата этапа",historyDate),h("label",{},"Событие",historyTitle),h("label",{},"Подробности",historyNote),addHistory);
 firstType.value=old?(isReverse?(old.secondType||old.relationType):(old.firstType||old.relationType))||"Знакомство":"Знакомство";
 secondType.value=old?(isReverse?(old.firstType||old.relationType):(old.secondType||old.relationType))||"Знакомство":"Знакомство";
 firstNotes.value=old?(isReverse?old.secondNotes:old.firstNotes)||"":"";
 secondNotes.value=old?(isReverse?old.firstNotes:old.secondNotes)||"":"";
 const drawSecondSide=()=>{secondSide.replaceChildren(h("h4",{},secondNamePlaceholder),h("label",{},"Тип отношений со стороны второго персонажа",secondType),h("label",{},"Заметки со стороны второго персонажа",secondNotes));};
 const secondNamePlaceholder=chars[second.characterId]?.name||second.title;
 mutual.addEventListener("change",()=>{secondSide.hidden=!mutual.checked;});
 secondSide.hidden=!mutual.checked;
 drawSecondSide();
 shared.value=old?.description||"";
 const firstName=chars[first.characterId]?.name||first.title,secondName=chars[second.characterId]?.name||second.title;
 const save=run(async()=>{
  const existing=pItems("Связь").find(r=>[r.firstCharacter,r.secondCharacter].sort().join("::")===[firstId,secondId].sort().join("::"));
  const oldFirstType=old?(isReverse?old.secondType:old.firstType):"",oldSecondType=old?(isReverse?old.firstType:old.secondType):"";
  const savedSecondType=mutual.checked?secondType.value:"";
  if(old&&(oldFirstType!==firstType.value||oldSecondType!==savedSecondType)){const last=historyEntries[historyEntries.length-1];if(!last||last.firstType!==firstType.value||last.secondType!==savedSecondType)historyEntries.push({id:"rel-history-"+Date.now(),date:new Date().toISOString().slice(0,10),title:"Изменение характера отношений",note:mutual.checked?"Изменился характер отношений.":"Связь стала односторонней или изменилась её взаимность.",firstType:firstType.value,secondType:savedSecondType});}
  const data={owner:me.uid,universeId:selectedUniverseId,type:"work",category:"Связь",title:firstName+" — "+secondName,description:shared.value.trim(),content:"",firstCharacter:firstId,secondCharacter:secondId,firstType:firstType.value,secondType:savedSecondType,firstNotes:firstNotes.value.trim(),secondNotes:mutual.checked?secondNotes.value.trim():"",mutual:mutual.checked,history:historyEntries,relationType:firstType.value,relationshipKey:[firstId,secondId].sort().join("::"),updatedAt:serverTimestamp()};
  if(existing)await updateDoc(doc(db,"universeItems",existing.id),data);
  else await addDoc(collection(db,"universeItems"),{...data,createdAt:serverTimestamp()});
  // Удаляем прежние двусторонние массивы: после сохранения единственный источник — запись связи.
  for(const person of [first,second]){
   if(Array.isArray(person.characterRelations))await updateDoc(doc(db,"universeItems",person.id),{characterRelations:person.characterRelations.filter(r=>r.characterId!==(person.id===firstId?secondId:firstId)),updatedAt:serverTimestamp()});
  }
  dlg.close();renderAuthorPage();
 });
 modal(old?"Редактирование связи":"Добавление связи",
  h("div",{className:"character-relation-editor"},
   h("div",{className:"character-relation-pair"},avatar(first.characterId?chars[first.characterId]?.avatar:"",firstName),h("span",{},"↔"),avatar(second.characterId?chars[second.characterId]?.avatar:"",secondName)),
   h("h3",{},firstName+" — "+secondName),
   h("p",{className:"project-form-hint"},old?"Изменения сохраняются в одной общей записи и сразу отражаются в обеих анкетах и на карте.":"Создай одну общую запись: она появится в обеих анкетах и на карте отношений."),
   h("h4",{},firstName),h("label",{},"Тип отношений со стороны "+firstName,firstType),h("label",{},"Заметки со стороны "+firstName,firstNotes),
   h("label",{className:"character-relation-mutual-toggle"},mutual,"Взаимная связь — второй персонаж тоже испытывает эти чувства / считает отношения такими же"),
   h("divider",{}),secondSide,
   h("label",{},"Общие заметки о связи",shared),historyPanel),
  btn(old?"Сохранить изменения":"Сохранить связь в карте",save,"primary"));
}
function editProjectCharacterProfile(item){
 const linked=item?.characterId?chars[item.characterId]:null,base=linked||{name:item?.title||"",status:"online",avatar:""};
 let characterId=item?.characterId||"",avatarData=base.avatar||"",avatarEmoji=base.avatarEmoji||"";
 const name=h("input",{value:base.name||item?.title||"",placeholder:"Полное имя персонажа",maxLength:40});
 const avatarFile=picker(),avatarPreview=h("div",{className:"project-character-form-avatar"});
 const drawAvatar=()=>avatarPreview.replaceChildren(avatarData?h("img",{src:avatarData,alt:"Аватар"}):h("span",{},avatarEmoji||"♙"));
 drawAvatar();
 const avatarActions=btn("Загрузить фотографию",async()=>{if(!avatarFile.files[0])return alert("Выбери фотографию");try{avatarData=await compress(avatarFile.files[0],320,95000);avatarEmoji="";drawAvatar();}catch(e){fail(e);}});
 const emojiChoices=["♙","👩🏻","👨🏻","👩🏼","👨🏽","👩🏿","👨🏿","🧑🏻‍🦰","👩🏻‍🦱","🧔🏻"];
 const emojiBar=h("div",{className:"character-avatar-presets"},...emojiChoices.map(emoji=>btn(emoji,()=>{avatarEmoji=emoji;avatarData="";drawAvatar();},avatarEmoji===emoji?"selected":"ghost")));
 const groups=[
  ["Основное",[
   ["nicknames","Прозвища и обращения","Как персонажа называют друзья, родственники и партнёры? Есть ли прозвище, которое он не любит?"],
   ["pronouns","Местоимения","Какие местоимения использует персонаж?"],
   ["species","Вид / раса","Человек, фантастический вид или другая принадлежность."],
   ["age","Возраст","Сколько персонажу полных лет на момент начала истории?"],
   ["birthDate","Дата рождения","День, месяц и год рождения; можно указать знак зодиака."],
   ["gender","Пол","Укажи пол персонажа."],
   ["nationality","Национальность","Национальность и этническое происхождение, если важно."],
   ["residence","Место проживания","Страна, город, район и тип жилья."],
   ["education","Образование и учёба","Учебное заведение, направление, курс и отношение к учёбе."],
   ["work","Работа","Где и кем работает персонаж? График и отношение к работе."]
  ]],
  ["Внешность",[
   ["height","Рост и телосложение","Рост в сантиметрах, комплекция и особенности фигуры."],
   ["bodyType","Тип телосложения","Выбери или опиши телосложение."],
   ["hairColor","Волосы","Цвет, длина и структура волос."],
   ["hairStyle","Причёска","Длина, форма и привычный способ укладки волос."],
   ["eyeColor","Глаза","Цвет, форма и особенности глаз."],
   ["skinTone","Кожа","Тон кожи, веснушки и другие особенности."],
   ["faceFeatures","Черты лица","Форма лица, нос, губы, брови, скулы и другие особенности."],
   ["distinctiveFeatures","Особые приметы","Шрамы, родинки, веснушки, татуировки, пирсинг и другие детали."],
   ["clothingStyle","Стиль одежды","Повседневная одежда, любимые вещи и аксессуары."],
   ["appearance","Общее описание внешности","Опиши внешность персонажа своими словами."],
   ["visualNotes","Визуальные заметки","Дополнительные детали внешнего вида и визуальные референсы словами."],
   ["voice","Голос и манера речи","Тембр, акцент, интонации, темп речи и характерные выражения."]
  ]],
  ["Психология",[
   ["temperament","Темперамент","Какой тип темперамента ближе персонажу? Это ориентир, а не строгий диагноз."],
   ["personality","Характер","Как персонаж ведёт себя в обычной жизни, в компании и в стрессовых ситуациях?"],
   ["strengths","Сильные стороны","Какие качества помогают персонажу справляться с трудностями?"],
   ["weaknesses","Слабые стороны","Какие недостатки мешают персонажу и что ему трудно признавать?"],
   ["fears","Страхи и комплексы","Чего персонаж боится? Какие ситуации вызывают тревогу или чувство неполноценности?"],
   ["desires","Желания и мечты","Чего персонаж хочет добиться? О чём мечтает и к чему стремится?"],
   ["values","Ценности и убеждения","Во что персонаж верит? Какими принципами руководствуется?"],
   ["abilities","Навыки и способности","Какими навыками, талантами или необычными способностями обладает персонаж? Есть ли ограничения?"],
   ["likes","Нравится","Что персонаж любит: занятия, вещи, людей, места и привычки."],
   ["dislikes","Не нравится","Что раздражает персонажа или вызывает отторжение?"],
   ["quote","Любимая цитата / фраза","Фраза, которая отражает персонажа или которую он часто произносит."]
  ]],
  ["Биография",[
   ["childhood","Детство и взросление","В какой семье рос персонаж? Каким ребёнком был? Как складывались отношения с родителями?"],
   ["lifePath","Жизненный путь","Что происходило после детства: учёба, переезды, отношения, работа и другие этапы жизни."],
   ["lifeEvents","Ключевые события","Перечисли эпизоды, которые сильно повлияли на персонажа и изменили его жизнь."],
   ["background","Прошлое","История персонажа до начала сюжета."],
   ["currentSituation","Текущая жизнь","Чем персонаж живёт на момент начала истории?"],
   ["goals","Цели и мотивация","К чему стремится и почему?"],
   ["biography","Дополнительная биография","Любые другие сведения о жизни персонажа."]
  ]],
  ["Отношения",[
   ["family","Семья и родственники","Кто входит в семью персонажа? Укажи имена, возраст и характер отношений."],
   ["friendsNarrative","Друзья и знакомые","Кто его ближайшие друзья? Где они познакомились и насколько доверяют друг другу?"],
   ["romanticRelationships","Романтические отношения","Есть ли партнёр или бывшие партнёры? Как складываются отношения?"],
   ["conflicts","Конфликты и неприязнь","С кем персонаж конфликтует? Из-за чего возникла неприязнь?"]
  ]],
  ["Образ жизни",[
   ["hobbies","Хобби и интересы","Чем персонаж занимается в свободное время? Какие у него увлечения?"],
   ["dailyRoutine","Распорядок дня","Во сколько просыпается и ложится спать? Как проходит обычный день?"],
   ["foodPreferences","Пищевые предпочтения","Что персонаж любит и не любит есть? Есть ли любимые блюда и напитки?"],
   ["habits","Привычки и бытовые особенности","Какие у него повседневные ритуалы, странности, полезные или вредные привычки?"]
  ]],
  ["Общение",[
   ["speechManner","Манера речи","Говорит быстро или медленно, громко или тихо? Использует сленг, мат, сарказм?"],
   ["favoriteExpressions","Любимые выражения","Есть ли слова, фразы или словечки, которые персонаж часто повторяет?"],
   ["messagingStyle","Стиль переписки","Как пишет сообщения: кратко или подробно, с пунктуацией, эмодзи и сокращениями?"],
   ["communicationStyle","Поведение в общении","Как ведёт себя с незнакомцами, друзьями, близкими и авторитетными людьми?"]
  ]],
  ["Секреты",[
   ["secrets","Тайны","Что персонаж скрывает от окружающих? Кто знает об этом?"],
   ["hiddenMotives","Скрытые мотивы","Есть ли причины поступать определённым образом, о которых окружающие не догадываются?"],
   ["regrets","Сожаления и невысказанное","О чём персонаж жалеет? Что хотел бы сказать, но не решается?"]
  ]]
 ];
 const inputs={},formPanels=[];
 groups.forEach(([heading,fields])=>{
  const panel=h("section",{className:"character-questionnaire-section"},h("h4",{},heading));
  fields.forEach(([key,label,hint])=>{
   const choiceSets={
    gender:["Женщина","Мужчина","Небинарный персонаж","Не указано","Другое"],
    bodyType:["Худощавое","Стройное","Спортивное","Среднее","Плотное","Полное","Мускулистое","Нестандартное","Другое"],
    hairColor:["Чёрный","Тёмно-каштановый","Каштановый","Русый","Светло-русый","Блонд","Рыжий","Белый","Седой","Розовый","Красный","Синий","Фиолетовый","Зелёный","Разноцветный","Другое"],
    eyeColor:["Карий","Тёмно-карий","Ореховый","Янтарный","Зелёный","Серо-зелёный","Голубой","Синий","Серый","Чёрный","Разные глаза","Другое"],
    skinTone:["Очень светлый","Светлый","Средний","Оливковый","Смуглый","Тёмный","Очень тёмный","Другое"],
    clothingStyle:["Повседневный","Классический","Деловой","Спортивный","Уличный","Гранж","Панк","Готический","Романтический","Минимализм","Винтаж","Альтернативный","Смешанный","Другое"],
    temperament:["Сангвиник","Холерик","Флегматик","Меланхолик","Смешанный","Не определён"],
    speechManner:["Спокойная и размеренная","Быстрая и эмоциональная","Тихая и осторожная","Громкая и уверенная","Резкая и прямолинейная","Мягкая и вежливая","Саркастичная","Ироничная","Сдержанная","Многословная","Немногословная","Зависит от собеседника","Другое"]
   };
   const value=profileValue(base,key)||"";
   let input,extra=[];
   if(choiceSets[key]){
    const listId="character-options-"+key+"-"+(item?.id||"new");
    input=h("input",{type:"text",value,placeholder:"Выбери вариант или введи свой",maxLength:500});
     input.setAttribute("list",listId);
    extra.push(h("datalist",{id:listId},...choiceSets[key].map(option=>h("option",{value:option}))));
   }else if(key==="birthDate"){
    input=h("input",{type:"text",value,placeholder:"Например: 14.06.2007",maxLength:80});
   }else{
    input=h("textarea",{rows:key==="appearance"||key==="biography"||key==="childhood"?4:3,value,placeholder:"Опиши персонажа своими словами…",maxLength:5000});
   }
   inputs[key]=input;
   panel.append(h("label",{className:"character-question"},h("b",{},label),h("small",{},hint),input,...extra));
  });
  formPanels.push([heading,panel]);
 });
 const projectPeople=pItems("Персонаж").filter(p=>p.id!==item?.id);
 const relationsPanel=h("section",{className:"character-questionnaire-section"},h("h4",{},"Друзья и знакомые"),h("p",{className:"project-form-hint"},"Здесь показаны все персонажи проекта. Создай одну общую связь — она появится в обеих анкетах."));
 const relationRows=h("div",{className:"character-relation-form-list"});
 const renderRelations=()=>{
  relationRows.replaceChildren();
  projectPeople.forEach(person=>{
   const relation=characterRelationBetween(item?.id||"__new_character__",person.id);
   const other=person.characterId?chars[person.characterId]:null;
   const label=relation?(relation.firstCharacter===(item?.id||"")?relation.firstType:relation.secondType):"Связи пока нет";
   const row=h("article",{className:"character-relation-form-row"},
    h("div",{className:"character-relation-form-person"},avatar(other?.avatar,other?.name||person.title),h("div",{},h("b",{},other?.name||person.title),h("small",{},label||"Связи пока нет"))),
    relation?.description?h("p",{className:"character-relation-shared-note"},relation.description):null,
    btn(relation?"Изменить связь":"＋ Добавить в карту отношений",()=>{if(!item?.id){alert("Сначала сохрани персонажа, затем добавляй связи.");return;}openCharacterRelationEditor(item.id,person.id);},relation?"ghost":"primary"));
   relationRows.append(row);
  });
  if(!projectPeople.length)relationRows.append(h("p",{className:"project-form-hint"}, "Добавь других персонажей проекта, чтобы создавать связи."));
 };
 renderRelations();relationsPanel.append(relationRows);
 const socialsRaw=profileValue(base,"socials");
 let socials={username:"",channelIds:[],channelsText:"",other:""};
 try{const parsed=JSON.parse(socialsRaw||"{}");if(parsed&&typeof parsed==="object")socials={...socials,...parsed};}catch{socials.other=socialsRaw||"";}
 const username=h("input",{value:socials.username||"",placeholder:"@username"});
 const channels=chats().filter(ch=>ch.type==="channel"&&(ch.creator===me.uid||ch.admins?.includes(me.uid)));
 const ownsChannels=h("select",{},new Option("Нет","no"),new Option("Да","yes"));
 ownsChannels.value=(socials.channelIds||[]).length?"yes":"no";
 const channelChecks=h("div",{className:"character-channel-checks"});
 channels.forEach(ch=>channelChecks.append(h("label",{className:"character-channel-option"},h("input",{type:"checkbox",value:ch.id,checked:(socials.channelIds||[]).includes(ch.id)}),h("span",{},ch.name||"Канал"))));
 channelChecks.hidden=ownsChannels.value!=="yes";ownsChannels.addEventListener("change",()=>{channelChecks.hidden=ownsChannels.value!=="yes";});
 const channelsText=h("textarea",{rows:3,value:socials.channelsText||"",placeholder:"Названия каналов, ссылки или usernames…"});
 const otherSocials=h("textarea",{rows:3,value:socials.other||"",placeholder:"Другие соцсети, ссылки и примечания…"});
 const socialsPanel=h("section",{className:"character-questionnaire-section"},h("h4",{},"Соцсети"),h("p",{className:"project-form-hint"},"Этот раздел связан с аккаунтами, чатами и каналами."),h("label",{className:"character-question"},h("b",{},"Username"),username),h("label",{className:"character-question"},h("b",{},"Владеет каналами?"),ownsChannels),h("div",{className:"character-channel-checks-wrap"},channelChecks),h("label",{className:"character-question"},h("b",{},"Какими каналами владеет?"),channelsText),h("label",{className:"character-question"},h("b",{},"Другие соцсети"),otherSocials));
 const notes=h("textarea",{rows:5,value:item?.characterNotes||"",placeholder:"Личные заметки об этом персонаже для текущего проекта…",maxLength:12000});
 const notesPanel=h("section",{className:"character-questionnaire-section"},h("h4",{},"Заметки по персонажу"),notes);
 const sections=[...formPanels,["Соцсети",socialsPanel],["Заметки",notesPanel]];
 const tabs=h("div",{className:"character-questionnaire-tabs"}),formBody=h("div",{className:"character-questionnaire-body"});
 const progress=h("div",{className:"character-questionnaire-progress"},h("div",{className:"character-questionnaire-progress-top"},h("b",{},"Заполнение анкеты"),h("span",{className:"character-questionnaire-progress-count"},"0%")),h("div",{className:"character-questionnaire-progress-track"},h("span",{className:"character-questionnaire-progress-fill"})));
 const progressFill=progress.querySelector(".character-questionnaire-progress-fill"),progressCount=progress.querySelector(".character-questionnaire-progress-count");
 formBody.replaceChildren(...sections.map(([label,panel])=>{panel.dataset.questionSection=label;return panel;}));
 const sectionFields=label=>{const panel=sections.find(x=>x[0]===label)?.[1];return panel?[...panel.querySelectorAll("input:not([type=checkbox]),textarea,select")].filter(el=>el!==avatarFile):[];};
 const updateQuestionnaireProgress=()=>{
  const all=[name,...sections.flatMap(([label])=>sectionFields(label))],filled=all.filter(el=>String(el.value||"").trim()).length,total=all.length,pct=total?Math.round(filled/total*100):0;
  progressFill.style.width=pct+"%";progressCount.textContent=pct+"% · "+filled+"/"+total+" полей";
  tabs.querySelectorAll("[data-tab-count]").forEach(el=>{const fields=sectionFields(el.dataset.tab),done=fields.filter(input=>String(input.value||"").trim()).length;el.textContent=el.dataset.tab+" · "+done+"/"+fields.length;});
 };
 const showSection=label=>{tabs.querySelectorAll("button").forEach(b=>b.classList.toggle("selected",b.dataset.tab===label));const target=sections.find(x=>x[0]===label)?.[1];if(target&&formBody.isConnected)target.scrollIntoView({behavior:"smooth",block:"start"});};
 sections.forEach(([label])=>{const b=btn(label,()=>showSection(label),label==="Основное"?"selected":"ghost");b.dataset.tab=label;b.dataset.tabCount="true";tabs.append(b);});
 [name,...sections.flatMap(([label])=>sectionFields(label))].forEach(input=>input.addEventListener("input",updateQuestionnaireProgress));
 updateQuestionnaireProgress();
 const plainText=()=>{
  const lines=["ПЕРСОНАЖ: "+name.value.trim()];
  groups.forEach(([heading,fields])=>{const values=fields.map(([key,label])=>[label,inputs[key].value.trim()]).filter(x=>x[1]);if(values.length){lines.push("",heading.toUpperCase());values.forEach(([label,value])=>lines.push(label+": "+value));}});
  lines.push("","СОЦСЕТИ","Юзернейм: "+(username.value.trim()||"не указан"));
  const owned=[...channelChecks.querySelectorAll("input:checked")].map(x=>channels.find(ch=>ch.id===x.value)?.name).filter(Boolean);
  lines.push("Владеет каналами: "+(ownsChannels.value==="yes"&&owned.length?owned.join(", "):"нет"));
  if(channelsText.value.trim())lines.push("Каналы: "+channelsText.value.trim());
  if(otherSocials.value.trim())lines.push("Другие соцсети: "+otherSocials.value.trim());
  if(notes.value.trim())lines.push("","ЗАМЕТКИ АВТОРА",notes.value.trim());
  return lines.join("\n");
 };
 const applyPlainText=raw=>{
  const labels=new Map();groups.forEach(([,fields])=>fields.forEach(([key,label])=>labels.set(label+":",key)));
  const sectionNames=new Set([...groups.map(([heading])=>heading.toUpperCase()),"СОЦСЕТИ","ЗАМЕТКИ АВТОРА"]);
  let activeKey="",buffer=[],area="",noteLines=[];
  const flush=()=>{if(activeKey)inputs[activeKey].value=buffer.join("\n").trim();activeKey="";buffer=[];};
  String(raw||"").split(/\r?\n/).forEach((line,index)=>{
   const trimmed=line.trim();
   if(index===0&&trimmed.startsWith("ПЕРСОНАЖ:")){name.value=trimmed.slice("ПЕРСОНАЖ:".length).trim();return;}
   if(sectionNames.has(trimmed.toLocaleUpperCase("ru"))){flush();area=trimmed.toLocaleUpperCase("ru");return;}
   if(area==="ЗАМЕТКИ АВТОРА"){noteLines.push(line);return;}
   if(area==="СОЦСЕТИ"){
    const match=line.match(/^(Юзернейм|Владеет каналами|Каналы|Другие соцсети):\s*(.*)$/i);
    if(match){const value=match[2].trim();if(match[1].toLowerCase()==="юзернейм")username.value=value==="не указан"?"":value;else if(match[1].toLowerCase()==="владеет каналами"){ownsChannels.value=value.toLowerCase()==="нет"?"no":"yes";channelChecks.hidden=ownsChannels.value!=="yes";}else if(match[1].toLowerCase()==="каналы")channelsText.value=value;else otherSocials.value=value;return;}
   }
   const found=[...labels.entries()].find(([label])=>line.startsWith(label));
   if(found){flush();activeKey=found[1];buffer=[line.slice(found[0].length).trim()];return;}
   if(activeKey){buffer.push(line);return;}
   if(area!=="ДРУЗЬЯ И ЗНАКОМЫЕ"&&area!=="СОЦСЕТИ"&&trimmed)noteLines.push(line);
  });
  flush();
  if(noteLines.length)notes.value=noteLines.join("\n").trim();
 };
 const form=h("div",{className:"character-questionnaire"},h("div",{className:"character-questionnaire-intro"},"Заполняй анкету в своём темпе. Подсказки помогут придумать детали, необязательные поля можно оставить пустыми."),h("div",{className:"character-questionnaire-title"},h("div",{},h("b",{},item?"Анкета персонажа":"Создание персонажа"),h("small",{}, "Аватар персонажа")),avatarPreview),h("div",{},h("b",{},"Выбери аватар"),emojiBar),h("label",{className:"character-question"},h("b",{},"Полное имя"),name),h("label",{className:"character-question"},h("b",{},"Фотография"),avatarFile,avatarActions),progress,tabs,formBody);
 showSection("Основное");
 const textEditor=h("textarea",{className:"character-profile-text-editor",rows:24,value:item?.content||"",placeholder:"Здесь появится обычный текст анкеты. Его можно свободно редактировать…",maxLength:50000});
 const textPanel=h("div",{className:"character-generated-profile"},textEditor);
 let mode=item?.profileMode==="text"?"text":"form";
 const modeSwitch=btn(mode==="text"?"← Вернуться к анкете":"Создать обычный текст",()=>{
  if(mode==="form"){textEditor.value=plainText();mode="text";modeSwitch.textContent="← Вернуться к анкете";modal("Текстовая анкета · "+name.value,modeBar,textPanel,btn("Сохранить",save,"primary"));}
  else{applyPlainText(textEditor.value);mode="form";modeSwitch.textContent="Создать обычный текст";modal(item?"Анкета персонажа":"Создать персонажа",form,modeBar,btn("Сохранить",save,"primary"));showSection("Основное");}
 });
 const modeBar=h("div",{className:"character-profile-modebar"},modeSwitch);
 const save=run(async()=>{
  if(mode==="text")applyPlainText(textEditor.value);
  if(!name.value.trim())return alert("Введи имя персонажа");
  const socialData={username:username.value.trim(),channelIds:ownsChannels.value==="yes"?[...channelChecks.querySelectorAll("input:checked")].map(x=>x.value):[],channelsText:channelsText.value.trim(),other:otherSocials.value.trim()};
  const profile={owner:me.uid,name:name.value.trim(),status:["online","recent","long"].includes(base.status)?base.status:"online",avatar:String(avatarData||"").slice(0,139000),avatarEmoji,socials:JSON.stringify(socialData)};
  Object.entries(inputs).forEach(([key,input])=>profile[key]=input.value.trim());
  if(linked)await setDoc(doc(db,"chars",characterId),profile,{merge:true});
  else{const ref=await addDoc(collection(db,"chars"),profile);characterId=ref.id;}
  const text=mode==="text"?textEditor.value:plainText();
  const projectData={owner:me.uid,universeId:selectedUniverseId,type:"work",category:"Персонаж",title:name.value.trim(),description:notes.value.trim().slice(0,3000),content:text.slice(0,50000),profileMode:mode,characterId,characterNotes:notes.value.trim(),updatedAt:serverTimestamp()};
  if(item)await updateDoc(doc(db,"universeItems",item.id),projectData);
  else await addDoc(collection(db,"universeItems"),{...projectData,createdAt:serverTimestamp()});
  dlg.close();renderAuthorPage();
 });
 if(mode==="text"){textEditor.value=item?.content||plainText();modal("Текстовая анкета · "+name.value,modeBar,textPanel,btn("Сохранить",save,"primary"));}
 else modal(item?"Анкета персонажа":"Создать персонажа",form,modeBar,btn("Сохранить",save,"primary"));
}
function editPItem(item,cat){
 if(cat==="Связь"&&item?.firstCharacter&&item?.secondCharacter){openCharacterRelationEditor(item.firstCharacter,item.secondCharacter);return;}
 if(cat==="Локация"){editProjectLocation(item);return;}
 if(cat==="Персонаж"){editProjectCharacterProfile(item);return;}
 const title=h("input",{value:item?.title||"",placeholder:"Название",maxLength:90}),description=h("textarea",{value:item?.description||"",placeholder:"Описание и заметки…",rows:5,maxLength:3000}),content=h("textarea",{value:item?.content||"",placeholder:"Текст и подробности…",rows:12,maxLength:50000});
 const fields=[h("label",{},"Название",title),h("label",{},cat==="Глава"?"Заметки главы":cat==="Персонаж"?"Заметки проекта":"Описание",description),h("label",{},"Подробности",content)];let extra={};
 if(cat==="Переписка"){
  const linkedChat=h("select",{},new Option("Выбрать существующую переписку",""),...chats().map(c=>new Option((c.type==="direct"?"ЛС · ":c.type==="group"?"Группа · ":"Канал · ")+chatName(c),c.id)));
  linkedChat.value=item?.chatId||"";
  const chapterBox=h("div",{className:"project-location-chapter-options"});
  const selected=new Set(item?.chapterIds||[]);
  pItems("Глава").forEach(ch=>chapterBox.append(h("label",{className:"project-location-chapter-option"},h("input",{type:"checkbox",value:ch.id,checked:selected.has(ch.id)}),h("span",{},ch.title))));
  fields.splice(1,0,h("label",{},"Связать с чатом / группой / каналом",linkedChat),h("small",{className:"project-form-hint"},"Используется исходная переписка: сообщения не копируются и остаются общими для всех участников."));
  fields.push(h("div",{},h("b",{},"Главы, в которых используется переписка"),chapterBox));
  extra={linkedChat,chapterBox};
 }
 if(cat==="Персонаж"){const linked=h("select",{},new Option("Без привязки к аккаунту",""),...myChars().map(([id,c])=>new Option(c.name,id)));linked.value=item?.characterId||"";fields.splice(1,0,h("label",{},"Связать с существующим персонажем (анкета и аватар будут общими)",linked),h("small",{className:"project-form-hint"},"Профиль не копируется. Один персонаж может участвовать в нескольких проектах."));extra.characterId=linked;}
 if(cat==="Заметка"){
  const characterBox=h("div",{className:"project-location-chapter-options"});
  const selected=new Set(item?.characterIds||[item?.characterId,item?.linkedCharacterId].filter(Boolean));
  pItems("Персонаж").forEach(person=>characterBox.append(h("label",{className:"project-location-chapter-option"},h("input",{type:"checkbox",value:person.id,checked:selected.has(person.id)}),h("span",{},person.title))));
  fields.splice(1,0,h("div",{},h("b",{},"Связать с персонажами"),h("small",{className:"project-form-hint"},"Заметка появится в анкетах всех выбранных персонажей."),characterBox));
  extra.characterBox=characterBox;
 }
 if(cat==="Локация"){
  const hashtag=h("input",{value:item?.hashtag||"",placeholder:"#название_локации",maxLength:40});
  const chapterBox=h("div",{className:"project-location-chapter-options"});
  const selected=new Set(item?.chapterIds||[]);
  pItems("Глава").forEach(ch=>{const label=h("label",{className:"project-location-chapter-option"},h("input",{type:"checkbox",value:ch.id,checked:selected.has(ch.id)}),h("span",{},ch.title));chapterBox.append(label);});
  const mapX=h("input",{type:"number",min:0,max:100,value:item?.mapX??50}),mapY=h("input",{type:"number",min:0,max:100,value:item?.mapY??50});
  fields.splice(1,0,h("label",{},"Уникальный хештег проекта",hashtag),h("small",{className:"project-form-hint"},"Используй этот тег в заметках и планировании, чтобы быстро находить место."),h("div",{className:"project-location-coordinates"},h("label",{},"Позиция на карте · X %",mapX),h("label",{},"Позиция на карте · Y %",mapY)),h("div",{},h("b",{},"Связанные главы"),chapterBox));
  extra={hashtag,mapX,mapY,chapterBox};
 }
 if(cat==="Связь"){const people=pItems("Персонаж"),one=h("select",{},new Option("Первый персонаж",""),...people.map(p=>new Option(p.title,p.id))),two=h("select",{},new Option("Второй персонаж",""),...people.map(p=>new Option(p.title,p.id))),kind=h("select",{},...["Друзья","Родственники","Пара","Бывшие партнёры","Знакомые","Соперники","Конфликт","Неприязнь","Сложные отношения","Другое"].map(v=>new Option(v,v)));one.value=item?.firstCharacter||"";two.value=item?.secondCharacter||"";kind.value=item?.relationType||"Друзья";fields.splice(1,0,h("label",{},"Первый персонаж",one),h("label",{},"Второй персонаж",two),h("label",{},"Тип отношений",kind));extra={firstCharacter:one,secondCharacter:two,relationType:kind};}
 modal(item?"Редактировать":"Добавить · "+cat,...fields,btn("Сохранить",run(async()=>{if(!title.value.trim())return alert("Добавь название");const data={owner:me.uid,universeId:selectedUniverseId,type:"work",category:cat,title:title.value.trim(),description:description.value.trim(),content:content.value,updatedAt:serverTimestamp()};if(cat==="Глава"&&!item)data.order=pItems("Глава").length;if(cat==="Переписка"){if(!extra.linkedChat.value)return alert("Выбери существующую переписку");const source=chats().find(c=>c.id===extra.linkedChat.value);data.chatId=extra.linkedChat.value;data.chatType=source?.type||"group";data.chapterIds=[...extra.chapterBox.querySelectorAll('input[type="checkbox"]:checked')].map(input=>input.value);}if(cat==="Персонаж")data.characterId=extra.characterId.value||"";if(cat==="Заметка")data.characterIds=[...extra.characterBox.querySelectorAll('input[type="checkbox"]:checked')].map(input=>input.value);if(cat==="Локация"){const tag=extra.hashtag.value.trim().replace(/^#/,"").replace(/[^\p{L}\p{N}_-]+/gu,"_").toLowerCase();if(!tag)return alert("Укажи хештег локации");if(pItems("Локация").some(x=>x.id!==item?.id&&(x.hashtag||"").replace(/^#/,"").toLowerCase()===tag))return alert("Такой хештег уже используется в этом проекте");data.hashtag="#"+tag;data.mapX=Math.max(0,Math.min(100,Number(extra.mapX.value)||0));data.mapY=Math.max(0,Math.min(100,Number(extra.mapY.value)||0));data.chapterIds=[...extra.chapterBox.querySelectorAll('input[type="checkbox"]:checked')].map(input=>input.value);}if(cat==="Связь"){if(!extra.firstCharacter.value||!extra.secondCharacter.value||extra.firstCharacter.value===extra.secondCharacter.value)return alert("Выбери двух разных персонажей");data.firstCharacter=extra.firstCharacter.value;data.secondCharacter=extra.secondCharacter.value;data.relationType=extra.relationType.value;}if(item)await updateDoc(doc(db,"universeItems",item.id),data);else await addDoc(collection(db,"universeItems"),{...data,createdAt:serverTimestamp()});dlg.close();})));
}
function openProjectCharacter(item){
 const linked=item.characterId?chars[item.characterId]:null,profileFields=[
 ["nicknames","Прозвища"],["pronouns","Местоимения"],["species","Вид / раса"],["age","Возраст"],["birthDate","Дата рождения"],["gender","Пол"],["nationality","Национальность"],["residence","Место проживания"],["education","Образование"],["work","Работа"],
 ["height","Рост"],["bodyType","Телосложение"],["hairColor","Волосы"],["hairStyle","Причёска"],["visualNotes","Визуальные заметки"],["eyeColor","Глаза"],["skinTone","Кожа"],["faceFeatures","Черты лица"],["distinctiveFeatures","Особые приметы"],["clothingStyle","Стиль одежды"],["appearance","Внешность"],["voice","Голос"],["speechManner","Манера речи"],
 ["temperament","Темперамент"],["personality","Характер"],["strengths","Сильные стороны"],["weaknesses","Слабые стороны"],["conflicts","Конфликты и неприязнь"],["fears","Страхи и комплексы"],["desires","Желания и мечты"],["values","Ценности и убеждения"],["abilities","Навыки и способности"],["likes","Нравится"],["dislikes","Не нравится"],["quote","Любимая фраза"],["habits","Привычки"],["hobbies","Хобби и интересы"],["dailyRoutine","Распорядок дня"],["foodPreferences","Пищевые предпочтения"],["communicationStyle","Поведение в общении"],["favoriteExpressions","Любимые выражения"],["messagingStyle","Стиль переписки"],["secrets","Тайны"],["hiddenMotives","Скрытые мотивы"],["regrets","Сожаления и невысказанное"],
 ["childhood","Детство"],["family","Семья"],["friendsNarrative","Друзья и знакомые"],["romanticRelationships","Романтические отношения"],["lifePath","Жизненный путь"],["lifeEvents","Ключевые события"],["background","Прошлое"],["currentSituation","Текущая жизнь"],["goals","Цели"],["biography","Биография"]
 ];
 const fieldGroup=(...keys)=>profileFields.filter(([key])=>keys.includes(key));
 const groups=[["Основное",fieldGroup("nicknames","pronouns","species","age","birthDate","gender","nationality","residence","education","work","occupation")],["Внешность",fieldGroup("height","bodyType","hairColor","hairStyle","visualNotes","eyeColor","skinTone","faceFeatures","distinctiveFeatures","clothingStyle","appearance","voice")],["Психология",fieldGroup("temperament","personality","strengths","weaknesses","fears","desires","values","abilities","likes","dislikes","quote","conflicts")],["Образ жизни",fieldGroup("habits","hobbies","dailyRoutine","foodPreferences")],["Общение",fieldGroup("speechManner","communicationStyle","favoriteExpressions","messagingStyle")],["Секреты",fieldGroup("secrets","hiddenMotives","regrets")],["Биография",fieldGroup("childhood","family","friendsNarrative","romanticRelationships","lifePath","lifeEvents","background","currentSituation","goals","biography")]];
 const profile=h("div",{className:"project-character-profile"});
 groups.forEach(([heading,fields])=>{const values=fields.map(([key,label])=>[label,profileValue(linked,key)]).filter(x=>x[1]);if(values.length)profile.append(h("section",{className:"char-profile-section"},h("h4",{},heading),...values.map(([label,value])=>h("div",{className:"character-profile-value"},h("b",{},label),h("p",{},value)))));});
 const relations=pItems("Персонаж").filter(p=>p.id!==item.id).map(person=>({person,relation:characterRelationBetween(item.id,person.id)})).filter(x=>x.relation);
 const relationBox=h("section",{className:"project-character-relations"},h("h4",{},"Друзья и знакомые"));
 relations.forEach(({person,relation})=>{const isFirst=relation.firstCharacter===item.id,other=person.characterId?chars[person.characterId]:null;const history=relation.history||[];relationBox.append(h("article",{className:"project-character-relation"},h("div",{className:"character-relation-form-person"},avatar(other?.avatar,other?.name||person.title),h("div",{},h("b",{},other?.name||person.title),h("small",{},isFirst?relation.firstType:relation.secondType))),h("p",{},isFirst?relation.firstNotes||"":relation.secondNotes||""),relation.description?h("small",{},relation.description):null,history.length?h("small",{},history.length+" этапов истории отношений · "+(history[history.length-1].date||"")):null,btn("Изменить связь и историю",()=>openCharacterRelationEditor(item.id,person.id),"ghost")));});
 if(!relations.length)relationBox.append(h("p",{}, "Связей пока нет."));
 const social={username:"",channelIds:[],other:""};try{Object.assign(social,JSON.parse(linked?.socials||"{}"));}catch{social.other=linked?.socials||"";}
 const socialsBox=h("section",{className:"project-character-socials"},h("h4",{},"Соцсети"),h("p",{},social.username||"Юзернейм не указан"));
 (social.channelIds||[]).forEach(id=>{const ch=chats().find(c=>c.id===id);if(ch)socialsBox.append(btn("Открыть · "+ch.name,()=>{dlg.close();openChat(ch.id);},"ghost"));});
 if(social.channelsText)socialsBox.append(h("p",{}, "Каналы: "+social.channelsText));if(social.other)socialsBox.append(h("p",{},social.other));
 const gallery=pItems("Галерея").filter(x=>x.characterId===item.id).sort((a,b)=>(Number(a.order??999999)-Number(b.order??999999))||((a.createdAt?.seconds||0)-(b.createdAt?.seconds||0))),galleryBox=h("section",{className:"project-character-gallery"},h("h4",{},"Галерея персонажа"),h("p",{className:"project-form-hint"},gallery.length+" изображений · нажми на снимок, чтобы открыть его крупно"));
 const galleryUpload=picker();galleryUpload.multiple=true;galleryUpload.accept="image/*";
 const openGalleryImage=index=>{
  const current=gallery[index];if(!current?.content)return;
  const image=h("img",{className:"character-gallery-lightbox-image",src:current.content,alt:current.title||"Изображение персонажа"});
  const caption=h("div",{className:"character-gallery-lightbox-caption"},h("b",{},current.title||"Изображение"),h("small",{},(index+1)+" из "+gallery.length));
  const body=h("div",{className:"character-gallery-lightbox"},image,caption);
  const controls=h("div",{className:"character-gallery-lightbox-controls"},
   btn("←",()=>openGalleryImage((index-1+gallery.length)%gallery.length),"ghost"),
   btn("Закрыть",()=>dlg.close(),"ghost"),
   btn("→",()=>openGalleryImage((index+1)%gallery.length),"ghost"));
  modal("Галерея персонажа",body,controls);
 };
 const galleryAdd=btn("＋ Добавить изображения",async()=>{
  if(!galleryUpload.files.length)return alert("Выбери изображения");
  try{
   let order=gallery.length;
   for(const file of [...galleryUpload.files]){
    if(!file.type.startsWith("image/"))continue;
    const content=await compress(file,900,30000);
    const data={owner:me.uid,universeId:selectedUniverseId,type:"work",category:"Галерея",characterId:item.id,title:file.name.replace(/\.[^.]+$/,"").slice(0,90)||"Изображение",description:"",content,order:order++,createdAt:serverTimestamp(),updatedAt:serverTimestamp()};
    const ref=await addDoc(collection(db,"universeItems"),data);
    universeItems=[...universeItems,{...data,id:ref.id,createdAt:{seconds:Math.floor(Date.now()/1000)}}];
   }
   galleryUpload.value="";dlg.close();openProjectCharacter(item);
  }catch(e){fail(e);}
 });
 galleryBox.append(galleryUpload,galleryAdd);
 gallery.forEach((pic,index)=>{
  const preview=btn("",()=>openGalleryImage(index),"ghost character-gallery-preview");
  preview.append(pic.content?h("img",{src:pic.content,alt:pic.title||"Изображение"}):h("span",{},"Нет изображения"));
  const actions=h("div",{className:"character-gallery-actions"},
   btn("←",run(async()=>{if(index===0)return;try{await Promise.all([updateDoc(doc(db,"universeItems",pic.id),{order:index-1,updatedAt:serverTimestamp()}),updateDoc(doc(db,"universeItems",gallery[index-1].id),{order:index,updatedAt:serverTimestamp()})]);universeItems=universeItems.map(x=>x.id===pic.id?{...x,order:index-1}:x.id===gallery[index-1].id?{...x,order:index}:x);dlg.close();openProjectCharacter(item);}catch(e){fail(e);}}),"ghost"),
   btn("→",run(async()=>{if(index===gallery.length-1)return;try{await Promise.all([updateDoc(doc(db,"universeItems",pic.id),{order:index+1,updatedAt:serverTimestamp()}),updateDoc(doc(db,"universeItems",gallery[index+1].id),{order:index,updatedAt:serverTimestamp()})]);universeItems=universeItems.map(x=>x.id===pic.id?{...x,order:index+1}:x.id===gallery[index+1].id?{...x,order:index}:x);dlg.close();openProjectCharacter(item);}catch(e){fail(e);}}),"ghost"),
   btn("Удалить",run(async()=>{if(!confirm("Удалить это изображение из галереи?"))return;try{await deleteDoc(doc(db,"universeItems",pic.id));universeItems=universeItems.filter(x=>x.id!==pic.id);dlg.close();openProjectCharacter(item);}catch(e){fail(e);}}),"ghost"));
  galleryBox.append(h("article",{className:"character-gallery-tile"},preview,h("div",{className:"character-gallery-tile-title"},pic.title||"Изображение "+(index+1)),actions));
 });
 if(!gallery.length)galleryBox.append(h("p",{className:"project-form-hint"},"Галерея пока пустая. Добавь фотографии, референсы внешности или варианты образа."));
 const notes=h("section",{className:"project-character-notes"},h("h4",{},"Заметки по персонажу"),h("p",{},item.characterNotes||"Заметок пока нет."));
 const targetNames=[item.title,linked?.name].filter(Boolean).map(x=>String(x).trim().toLocaleLowerCase("ru")).filter(Boolean);
 const chapterEntries=pItems("Глава").flatMap(chapter=>(chapter.storyBlocks||[]).filter(block=>{
  const participants=Array.isArray(block.participants)?block.participants:[String(block.participants||"").split(/[,;|\n]/)];
  const names=participants.flat().map(x=>String(x?.name||x||"").trim().toLocaleLowerCase("ru")).filter(Boolean);
  const searchable=[block.title,block.text,block.author,block.participants].map(x=>String(x||"")).join("\n").toLocaleLowerCase("ru");
  return targetNames.some(target=>names.includes(target)||searchable.includes(target+":")||searchable.includes(target));
 }).map(block=>({chapter,block})));
 const conversationsBox=h("section",{className:"project-character-linked-section"},h("h4",{},"Переписки и публикации"),h("small",{},chapterEntries.length+" упоминаний в главах"));
 if(chapterEntries.length)chapterEntries.forEach(({chapter,block})=>{
  const excerpt=String(block.text||"").replace(/\s+/g," ").slice(0,180);
  conversationsBox.append(h("article",{className:"project-character-linked-card"},h("div",{},h("b",{},block.title||({direct:"Личная переписка",group:"Групповая переписка",channel:"Публикация в канале"}[block.kind]||"Встроенная переписка")),h("small",{},chapter.title+" · "+(block.date||"Дата не указана"))),excerpt?h("p",{},excerpt):null,btn("Открыть в главе",()=>{selectedUniverseCategory="Сюжет";selectedChapterId=chapter.id;dlg.close();renderAuthorPage();setTimeout(()=>{const editor=$("authorPage")?.querySelector(".story-rich-editor");const target=[...(editor?.querySelectorAll("[data-story-block]")||[])].find(node=>node.dataset.storyBlock===block.id);target?.scrollIntoView({behavior:"smooth",block:"center"});if(target){target.classList.add("story-scene-focus");setTimeout(()=>target.classList.remove("story-scene-focus"),1400);}},180);},"ghost")));
 });else conversationsBox.append(h("p",{},"Переписки с участием персонажа появятся здесь после добавления его в блоки переписок глав."));
 const linkedLocations=pItems("Локация").filter(location=>(location.locationCharacters||[]).some(entry=>entry.characterId===item.id));
 const locationsBox=h("section",{className:"project-character-linked-section"},h("h4",{},"Связанные локации"),h("small",{},linkedLocations.length+" мест"));
 if(linkedLocations.length)linkedLocations.forEach(location=>locationsBox.append(h("article",{className:"project-character-linked-card"},h("b",{},location.title),h("small",{},[location.locationCategory,location.city,location.country].filter(Boolean).join(" · ")),location.hashtag?h("p",{},location.hashtag):null,btn("Открыть локацию",()=>editPItem(location,"Локация"),"ghost"))));
 else locationsBox.append(h("p",{},"Локации можно связать с персонажем в анкете соответствующего места."));
 const noteEntries=pItems("Заметка").filter(note=>note.characterId===item.id||note.linkedCharacterId===item.id||(note.characterIds||[]).includes(item.id));
 const notesArchive=h("section",{className:"project-character-linked-section"},h("h4",{},"Связанные заметки"),h("small",{},noteEntries.length+" заметок"));
 noteEntries.forEach(note=>notesArchive.append(h("article",{className:"project-character-linked-card"},h("b",{},note.title),h("p",{},note.content||note.description||""),btn("Открыть заметку",()=>editPItem(note,"Заметка"),"ghost"))));
 const header=h("header",{className:"character-profile-hero"},
  h("div",{className:"character-profile-hero-avatar"},linked?.avatar?h("img",{src:linked.avatar,alt:linked.name||item.title}):h("span",{},linked?.avatarEmoji||"♙")),
  h("div",{className:"character-profile-hero-copy"},h("h2",{},linked?.name||item.title),h("p",{},[profileValue(linked,"age"),profileValue(linked,"occupation")||profileValue(linked,"work"),profileValue(linked,"nationality")].filter(Boolean).join(" · ")||"Анкета персонажа"),h("small",{},linked?.socials?String(linked.socials).slice(0,100):"")),
  h("span",{className:"character-profile-number"},"ПЕРСОНАЖ")
 );
 const left=h("div",{className:"character-profile-left"},
  h("section",{className:"character-profile-summary"},h("h3",{},"Анкета"),profile.childNodes.length?profile:h("p",{},"Анкета пока не заполнена.")),
  relationBox,socialsBox,conversationsBox,locationsBox,notes,notesArchive
 );
 const right=h("aside",{className:"character-profile-right"},
  h("div",{className:"character-profile-moodboard-heading"},h("h3",{},"Moodboard"),h("span",{}, "✧ "+gallery.length+" фото")),
  galleryBox
 );
 const body=h("div",{className:"character-profile-screen"},header,h("div",{className:"character-profile-columns"},left,right));
 dlg.classList.add("character-profile-dialog");
 dlg.addEventListener("close",()=>dlg.classList.remove("character-profile-dialog"),{once:true});
 modal("Персонаж · "+(linked?.name||item.title),body,h("div",{className:"project-character-detail-actions"},btn("Изменить анкету",()=>{dlg.close();editPItem(item,"Персонаж");},"primary"),btn("🗑 Удалить персонажа",()=>{dlg.close();deleteProjectCharacter(item);},"danger")));
}
function openRelationHistory(relation){
 const history=pItems("История связи").filter(x=>x.relationId===relation.id).sort((a,b)=>(a.eventDate||"").localeCompare(b.eventDate||"")),list=h("div",{className:"project-relation-history"});
 history.forEach(entry=>list.append(h("article",{className:"project-history-entry"},h("time",{},entry.eventDate||"Без даты"),h("b",{},entry.title),h("p",{},entry.description||entry.content||""),btn("Удалить",()=>pDelete(entry),"ghost"))));
 const date=h("input",{type:"date"}),title=h("input",{placeholder:"Что изменилось?",maxLength:90}),details=h("textarea",{placeholder:"Описание события или этапа отношений…",rows:4,maxLength:3000});
 modal("История отношений · "+relation.title,list,h("h4",{},"Добавить событие"),h("label",{},"Дата",date),h("label",{},"Событие",title),h("label",{},"Подробности",details),btn("Сохранить событие",run(async()=>{if(!title.value.trim())return alert("Укажи событие");await addDoc(collection(db,"universeItems"),{owner:me.uid,universeId:selectedUniverseId,type:"work",category:"История связи",relationId:relation.id,title:title.value.trim(),eventDate:date.value||"",description:details.value.trim(),content:"",createdAt:serverTimestamp(),updatedAt:serverTimestamp()});dlg.close();openRelationHistory(relation);})));
}

async function deleteCharacterRelation(relation){
 if(!confirm("Удалить общую связь? Она исчезнет из обеих анкет и с карты отношений, сами персонажи останутся."))return;
 await deleteDoc(doc(db,"universeItems",relation.id));
 renderAuthorPage();
}

async function deleteProjectCharacter(person){
 const linked=person.characterId?chars[person.characterId]:null;
 const relations=pItems("Связь").filter(r=>r.firstCharacter===person.id||r.secondCharacter===person.id);
 const legacy=pItems("Персонаж").filter(p=>(p.characterRelations||[]).some(r=>r.characterId===person.id));
 const storyRefs=pItems("Глава").reduce((n,ch)=>n+(ch.storyBlocks||[]).filter(b=>String(b.participants||"").toLocaleLowerCase("ru").includes(String(person.title||"").toLocaleLowerCase("ru"))).length,0);
 const channelRefs=linked?chats().filter(ch=>charsOf(ch).includes(person.characterId)).length:0;
 const locationRefs=pItems("Локация").filter(location=>(location.locationCharacters||[]).some(entry=>entry.characterId===person.id)).length;
 const linkedNotes=pItems("Заметка").filter(note=>note.characterId===person.id||note.linkedCharacterId===person.id||(note.characterIds||[]).includes(person.id));
 const galleryRefs=pItems("Галерея").filter(pic=>pic.characterId===person.id).length;
 if(!confirm("Удалить персонажа «"+person.title+"» из проекта?\n\nСвязанные данные:\n"+storyRefs+" упоминаний в сюжетных переписках\n"+relations.length+" общих связей\n"+channelRefs+" чатов/каналов\n"+locationRefs+" локаций\n"+linkedNotes.length+" заметок\n"+galleryRefs+" изображений галереи\n\nБудут удалены только проектная анкета, связи и изображения галереи. Заметки, главы, переписки и глобальный профиль останутся. Ссылки на персонажа будут очищены."))return;
 try{
  for(const relation of relations)await deleteDoc(doc(db,"universeItems",relation.id));
  for(const location of pItems("Локация").filter(location=>(location.locationCharacters||[]).some(entry=>entry.characterId===person.id)))await updateDoc(doc(db,"universeItems",location.id),{locationCharacters:(location.locationCharacters||[]).filter(entry=>entry.characterId!==person.id),updatedAt:serverTimestamp()});
  for(const note of linkedNotes){const patch={updatedAt:serverTimestamp()};if(note.characterId===person.id)patch.characterId="";if(note.linkedCharacterId===person.id)patch.linkedCharacterId="";if(note.characterIds)patch.characterIds=note.characterIds.filter(id=>id!==person.id);await updateDoc(doc(db,"universeItems",note.id),patch);}
  for(const pic of pItems("Галерея").filter(pic=>pic.characterId===person.id))await deleteDoc(doc(db,"universeItems",pic.id));
  for(const owner of legacy)await updateDoc(doc(db,"universeItems",owner.id),{characterRelations:(owner.characterRelations||[]).filter(r=>r.characterId!==person.id),updatedAt:serverTimestamp()});
  await deleteDoc(doc(db,"universeItems",person.id));
  // Если проектный персонаж связан с личным персонажем текущего аккаунта,
  // удаляем и его из «Мои персонажи» в мессенджере.
  if(linked && linked.owner===me.uid){
   await deleteDoc(doc(db,"chars",person.characterId));
   if(activePersonaId===person.characterId){activePersonaId="";saveActivePersona(me.uid,"");}
   delete chars[person.characterId];
   render();
   renderMessages();
  }
  universeItems=universeItems.filter(entry=>entry.id!==person.id&&!(entry.category==="Галерея"&&entry.characterId===person.id));
  renderAuthorPage();
 }catch(error){fail(error);}
}

function pDelete(item){if(confirm("Удалить материал?"))deleteDoc(doc(db,"universeItems",item.id)).catch(fail);}
function addItemOwnershipEvent(item){
 const from=h("input",{value:item.ownerName||"",placeholder:"Текущий владелец"});
 const to=h("input",{placeholder:"Новый владелец"});
 const date=h("input",{type:"date",value:new Date().toISOString().slice(0,10)});
 const note=h("textarea",{rows:3,placeholder:"Почему или при каких обстоятельствах предмет перешёл к нему?"});
 modal("История владения · "+item.title,h("label",{},"От кого",from),h("label",{},"К кому",to),h("label",{},"Дата",date),h("label",{},"Обстоятельства",note),btn("Сохранить передачу",run(async()=>{
  if(!to.value.trim())return alert("Укажи нового владельца");
  const entry={from:from.value.trim(),to:to.value.trim(),date:date.value,note:note.value.trim()};
  await updateDoc(doc(db,"universeItems",item.id),{ownerName:entry.to,ownershipHistory:[...(item.ownershipHistory||[]),entry],updatedAt:serverTimestamp()});
  dlg.close();renderAuthorPage();
 })));
}
function renderStoryConversationCard(card,block){
 const labels={direct:"ЛИЧНАЯ ПЕРЕПИСКА",group:"ГРУППОВАЯ ПЕРЕПИСКА",channel:"ПОСТ В КАНАЛЕ"};
 card.className="story-embedded-chat"+(block.kind==="channel"?" story-embedded-channel":"");card.dataset.storyKind=block.kind||"direct";card.contentEditable="false";card.replaceChildren();
 const top=document.createElement("div");top.className="story-embedded-chat-top";const label=document.createElement("span");label.textContent=labels[block.kind]||"ВСТРОЕННАЯ ПЕРЕПИСКА";top.append(label);
 if(block.title){const title=document.createElement("strong");title.textContent=" · "+block.title;top.append(title);}
 const meta=document.createElement("div");meta.className="story-embedded-chat-meta";meta.textContent=[block.participants,block.date].filter(Boolean).join(" · ");card.append(top);if(meta.textContent)card.append(meta);
 if(block.kind==="channel"){
  const post=document.createElement("div");post.className="story-channel-post";const author=document.createElement("div");author.className="story-channel-author";
  const avatar=document.createElement("span");avatar.className="story-message-avatar";avatar.textContent=(block.participants||"К").trim().slice(0,1).toLocaleUpperCase("ru");
  const authorName=document.createElement("b");authorName.textContent=block.participants||"Автор канала";author.append(avatar,authorName);
  const text=document.createElement("div");text.className="story-channel-text";text.textContent=block.text||"";post.append(author,text);card.append(post);
 }else{
  const messages=document.createElement("div");messages.className="story-message-list";const lines=String(block.text||"").split(/\r?\n/).filter(line=>line.trim()),speakers=[];
  const parsed=lines.map((line,index)=>{const match=line.match(/^([^:\n]{1,40}):\s*(.*)$/);const name=match?match[1].trim():(block.participants||"Участник").split(/[,;|]/)[0].trim()||"Участник";if(!speakers.includes(name))speakers.push(name);return{name,text:match?match[2]:line,index};});
  parsed.forEach(message=>{const side=speakers.length>1&&speakers.indexOf(message.name)%2===1?"right":"left";const row=document.createElement("div");row.className="story-message-row "+side;
   const avatar=document.createElement("span");avatar.className="story-message-avatar";avatar.textContent=message.name.slice(0,1).toLocaleUpperCase("ru");
   const bubble=document.createElement("div");bubble.className="story-message-bubble";const name=document.createElement("b");name.className="story-message-name";name.textContent=message.name;
   const body=document.createElement("div");body.className="story-message-text";body.textContent=message.text;bubble.append(name,body);if(side==="left")row.append(avatar,bubble);else row.append(bubble,avatar);messages.append(row);});
  if(!parsed.length){const empty=document.createElement("div");empty.className="story-message-empty";empty.textContent="Пока нет сообщений";messages.append(empty);}card.append(messages);
 }
 card.title="Нажми, чтобы изменить этот блок";
}
function buildStoryMessageComposer(initialText,kind,people){
 const root=h("div",{className:"story-message-composer"});
 let rows=[];
 const parsed=String(initialText||"").split(/\r?\n/).filter(x=>x.trim()).map(line=>{const m=line.match(/^([^:\n]{1,60}):\s*(.*)$/);return {name:m?m[1].trim():"",text:m?m[2]:line};});
 const makeRow=(name,value)=>{
  const row=h("div",{className:"story-compose-row"});
  const character=h("select",{},new Option("Выбрать персонажа",""),...people.map(x=>new Option(x.title,x.title)));
  const custom=h("input",{value:name||"",placeholder:"Имя отправителя",maxLength:60});
  const message=h("textarea",{value:value||"",placeholder:kind==="channel"?"Текст публикации…":"Текст сообщения…",rows:2,maxLength:5000});
  if(people.some(x=>x.title===name))character.value=name;
  character.addEventListener("change",()=>{if(character.value)custom.value=character.value;});
  row.append(h("div",{className:"story-compose-author"},character,custom),message);
  const entry={row,character,custom,message};
  row.append(btn("×",()=>{rows=rows.filter(x=>x!==entry);row.remove();},"ghost story-compose-remove"));
  rows.push(entry);return entry;
 };
 root.replaceChildren();
 if(kind==="channel"){
  const entry=makeRow(parsed[0]?.name||"",parsed.map(x=>x.text).join("\n"));
  root.append(h("div",{className:"story-compose-heading"},"Автор и текст публикации"),entry.row);
 }else{
  (parsed.length?parsed:[{name:"",text:""}]).forEach(x=>root.append(makeRow(x.name,x.text).row));
  root.append(btn("＋ Добавить сообщение",()=>{const entry=makeRow("","");root.insertBefore(entry.row,root.lastChild);entry.message.focus();},"ghost story-compose-add"));
 }
 return {element:root,getText:()=>rows.map(x=>kind==="channel"?x.message.value.trim():((x.custom.value.trim()||x.character.value||"Участник")+": "+x.message.value.trim())).filter(Boolean).join("\n"),getAuthors:()=>[...new Set(rows.map(x=>x.custom.value.trim()||x.character.value).filter(Boolean))]};
}
function editStoryConversationBlock(block,card,active,onChange,people=[]){
 const kind=h("select",{},new Option("Личная переписка","direct"),new Option("Групповая переписка","group"),new Option("Пост в канале","channel"));
 kind.value=block.kind||"direct";
 const participants=h("input",{value:block.participants||"",placeholder:"Участники / автор",maxLength:300});
 const date=h("input",{value:block.date||"",placeholder:"Дата и время",maxLength:80});
 const heading=h("input",{value:block.title||"",placeholder:"Название блока",maxLength:100});
 let composer=buildStoryMessageComposer(block.text||"",kind.value,people);
 const host=h("div",{className:"story-message-composer-host"},composer.element);
 kind.addEventListener("change",()=>{const value=composer.getText();composer=buildStoryMessageComposer(value,kind.value,people);host.replaceChildren(composer.element);});
 modal("Изменить встроенный блок",
  h("label",{},"Тип",kind),h("label",{},"Участники / автор",participants),
  h("label",{},"Дата и время",date),h("label",{},"Заголовок",heading),
  h("label",{},"Сообщения / публикация",host),
  btn("Сохранить изменения",run(()=>{
   const text=composer.getText();if(!text.trim())return alert("Добавь хотя бы одно сообщение или текст публикации");
   Object.assign(block,{kind:kind.value,participants:participants.value.trim()||composer.getAuthors().join(", "),date:date.value.trim(),title:heading.value.trim(),text});
   renderStoryConversationCard(card,block);onChange();dlg.close();
  }))
 );
}
function renderStorySceneCard(card,scene){
 card.className="story-scene-divider";card.contentEditable="false";card.dataset.sceneBlock=scene.id;card.replaceChildren();
 const eyebrow=document.createElement("span");eyebrow.className="story-scene-eyebrow";eyebrow.textContent="СЦЕНА";
 const title=document.createElement("strong");title.className="story-scene-title";title.textContent=scene.title||"Новая сцена";
 const details=document.createElement("div");details.className="story-scene-details";
 details.textContent=[scene.location,scene.time,scene.pov].filter(Boolean).join(" · ");
 card.append(eyebrow,title);if(details.textContent)card.append(details);
 card.title="Нажми, чтобы изменить параметры сцены";
}
function editStorySceneBlock(scene,card,active,onChange,onRefresh=()=>{},projectLocations=[],projectCharacters=[]){
 const title=h("input",{value:scene.title||"",placeholder:"Например: Встреча на вокзале",maxLength:100});
 const location=h("select",{},new Option("Не выбрана локация",""),...projectLocations.map(x=>new Option(x.title,x.id)));
 const pov=h("select",{},new Option("Не выбран персонаж",""),...projectCharacters.map(x=>new Option(x.title,x.id)));
 if(scene.locationId&&projectLocations.some(x=>x.id===scene.locationId))location.value=scene.locationId;
 else if(scene.location){const match=projectLocations.find(x=>x.title===scene.location);if(match)location.value=match.id;else{location.add(new Option(scene.location,"legacy-location"),1);location.value="legacy-location";}}
 if(scene.povCharacterId&&projectCharacters.some(x=>x.id===scene.povCharacterId))pov.value=scene.povCharacterId;
 else if(scene.pov){const match=projectCharacters.find(x=>x.title===scene.pov);if(match)pov.value=match.id;else{pov.add(new Option(scene.pov,"legacy-character"),1);pov.value="legacy-character";}}
 const time=h("input",{value:scene.time||"",placeholder:"Время / дата",maxLength:100});
 modal("Параметры сцены",
  h("label",{},"Название сцены",title),h("label",{},"Локация проекта",location),
  h("label",{},"Время",time),h("label",{},"Персонаж / точка зрения",pov),
  h("small",{className:"project-form-hint"},"Списки берутся из разделов «Локации» и «Персонажи» этого проекта."),
  btn("Сохранить сцену",run(()=>{
   const selectedLocation=projectLocations.find(x=>x.id===location.value);
   const selectedCharacter=projectCharacters.find(x=>x.id===pov.value);
   Object.assign(scene,{title:title.value.trim(),location:selectedLocation?.title||(location.value==="legacy-location"?location.options[location.selectedIndex]?.text:"")||"",locationId:selectedLocation?.id||"",time:time.value.trim(),pov:selectedCharacter?.title||(pov.value==="legacy-character"?pov.options[pov.selectedIndex]?.text:"")||"",povCharacterId:selectedCharacter?.id||""});
   renderStorySceneCard(card,scene);onChange();onRefresh();dlg.close();
  }))
 );
}
function storyWordCount(text){return (String(text||"").trim().match(/\S+/g)||[]).length;}
function sanitizeStoryHtml(raw){
 const parsed=new DOMParser().parseFromString(String(raw||""),"text/html");
 const allowed=new Set(["P","DIV","BR","STRONG","B","EM","I","U","H1","H2","H3","UL","OL","LI","BLOCKQUOTE"]);
 const walk=node=>{[...node.childNodes].forEach(child=>{if(child.nodeType===1){if(!allowed.has(child.tagName)){child.replaceWith(...child.childNodes);return;}const isStoryBlock=child.tagName==="DIV"&&child.hasAttribute("data-story-block");
    const isSceneBlock=child.tagName==="DIV"&&child.hasAttribute("data-scene-block");
    const blockId=isStoryBlock?child.getAttribute("data-story-block"):"";
    const blockKind=isStoryBlock?child.getAttribute("data-story-kind"):"";
    const sceneId=isSceneBlock?child.getAttribute("data-scene-block"):"";
    [...child.attributes].forEach(attr=>child.removeAttribute(attr.name));
    if(isStoryBlock&&blockId){child.setAttribute("class","story-embedded-chat");child.setAttribute("data-story-block",blockId);if(["direct","group","channel"].includes(blockKind))child.setAttribute("data-story-kind",blockKind);child.setAttribute("contenteditable","false");}
    if(isSceneBlock&&sceneId){child.setAttribute("class","story-scene-divider");child.setAttribute("data-scene-block",sceneId);child.setAttribute("contenteditable","false");}
    walk(child);}else if(child.nodeType!==3)child.remove();});};
 walk(parsed.body);return parsed.body.innerHTML;
}
function storyContentHtml(value){
 const raw=String(value||"");
 if(/<\/?[a-z][^>]*>/i.test(raw))return sanitizeStoryHtml(raw);
 const box=document.createElement("div");box.textContent=raw;return box.innerHTML.replace(/\n/g,"<br>");
}
function renderAuthorPage(){
 const page=$("authorPage");if(!page||!me||!authorMode)return;
 saveLastLocation();
 const universe=universes.find(u=>u.id===selectedUniverseId);
 const sections=[["Сюжет","📖","главы, сцены и развитие истории"],["Персонажи","♙","анкеты, характеры и отношения"],["Переписки","▢","чаты, группы и каналы проекта"],["Локации","◎","места действия и их описания"],["Заметки","▤","идеи, мысли и черновики"],["Инструменты","⌘","статистика и рабочие инструменты проекта"]];
 if(!universe){
  const cards=universes.map(u=>h("article",{className:"project-card"},h("button",{className:"project-card-main",onclick:()=>selectUniverse(u.id)},u.cover?h("img",{className:"project-cover-thumb",src:u.cover,alt:""}):h("span",{className:"project-cover-thumb project-cover-placeholder"},"♧"),h("span",{className:"project-card-copy"},h("b",{},u.title),h("small",{},u.description||"Твои истории и творческие миры"),h("span",{className:"project-status"},u.status||"В работе")),h("span",{className:"project-arrow"},"›")),h("div",{className:"project-card-footer"},h("small",{}, "Изменён: "+new Date((u.updatedAt?.seconds||u.createdAt?.seconds||0)*1000).toLocaleDateString("ru-RU")),btn("Изменить",()=>editUniverse(u),"ghost"))));
  page.replaceChildren(h("div",{className:"author-project-heading"},h("h1",{},"Мои проекты"),h("p",{},"Твои истории и творческие миры")),h("div",{className:"project-list-heading"},h("b",{},"Проектов: "+universes.length),btn("＋ Создать проект",()=>editUniverse(),"project-add-icon")),cards.length?h("div",{className:"project-list"},...cards):h("div",{className:"author-empty"},h("b",{},"Пока нет проектов"),h("p",{},"Создай первый проект — все материалы будут храниться внутри него.")));return;
 }
 const head=h("div",{className:"project-breadcrumb"},btn("← Мои проекты",()=>selectUniverse(null),"ghost"),h("span",{},"/ "+universe.title));
 const hero=h("div",{className:"project-detail-hero"},h("div",{},h("h1",{},universe.title),h("p",{},universe.description||"Твои истории и творческие миры"),h("span",{className:"project-status"},universe.status||"В работе")),btn("⚙",()=>editUniverse(universe),"ghost"));
 if(selectedUniverseCategory==="Все"){
  const sectionCards=sections.map(([name,icon,desc])=>
   h("button",{type:"button",className:"project-section-card",onclick:()=>{selectedUniverseCategory=name;renderAuthorPage();}},h("span",{className:"project-section-icon"},icon),h("span",{className:"project-section-copy"},h("b",{},name),h("small",{},desc)),h("span",{className:"project-arrow"},"›"))
  );
  page.replaceChildren(head,hero,h("div",{className:"project-space-heading"},h("b",{},"Пространство проекта"),h("small",{},"Выбери нужный раздел")),h("div",{className:"project-section-list"},...sectionCards));return;
 }
 selectedUniverseCategory=String(selectedUniverseCategory||"Все").trim();
 const back=()=>{selectedUniverseCategory="Все";renderAuthorPage();};
 const top=h("div",{className:"project-section-top"},btn("← Проект",back,"ghost"),h("h2",{},selectedUniverseCategory));
 if(selectedUniverseCategory==="Сюжет"){
  const chapters=pItems("Глава").sort((a,b)=>(Number(a.order??999999)-Number(b.order??999999)) || ((a.createdAt?.seconds||0)-(b.createdAt?.seconds||0)));
  if(!chapters.some(x=>x.id===selectedChapterId))selectedChapterId=chapters[0]?.id||null;
  const active=chapters.find(x=>x.id===selectedChapterId);
  const left=h("aside",{className:"story-chapter-list"},h("div",{className:"story-pane-title"},h("b",{},"Главы"),btn("＋",()=>editPItem(null,"Глава"),"ghost")));
  chapters.forEach((ch,i)=>{
   const row=h("div",{className:"story-chapter-row"});
   row.append(h("button",{className:"story-chapter "+(ch.id===selectedChapterId?"active":""),onclick:()=>{selectedChapterId=ch.id;renderAuthorPage();}},h("small",{},"Глава "+String(i+1).padStart(2,"0")),h("b",{},ch.title)));
   row.append(btn("↑",run(async()=>{if(i===0)return;const prev=chapters[i-1];await Promise.all([updateDoc(doc(db,"universeItems",ch.id),{order:i-1,updatedAt:serverTimestamp()}),updateDoc(doc(db,"universeItems",prev.id),{order:i,updatedAt:serverTimestamp()})]);}),"ghost story-order"));
   row.append(btn("↓",run(async()=>{if(i===chapters.length-1)return;const next=chapters[i+1];await Promise.all([updateDoc(doc(db,"universeItems",ch.id),{order:i+1,updatedAt:serverTimestamp()}),updateDoc(doc(db,"universeItems",next.id),{order:i,updatedAt:serverTimestamp()})]);}),"ghost story-order"));
   row.append(btn("✎",()=>editPItem(ch,"Глава"),"ghost story-order"));
   row.append(btn("×",run(async()=>{if(!confirm("Удалить главу? Её текст и заметки будут удалены."))return;await deleteDoc(doc(db,"universeItems",ch.id));if(selectedChapterId===ch.id)selectedChapterId=null;}),"ghost story-order"));
   left.append(row);
  });
  const center=h("section",{className:"story-editor"});
  if(active){
   const title=h("input",{className:"story-title-input",value:active.title,placeholder:"Название главы",maxLength:90});
   const editor=h("div",{className:"story-rich-editor",contentEditable:"true",spellcheck:"true",role:"textbox","aria-label":"Текст главы"});
   editor.innerHTML=storyContentHtml(active.content||"");
   editor.querySelectorAll("[data-scene-block]").forEach(card=>{
    const scene=(active.sceneBlocks||[]).find(x=>x.id===card.dataset.sceneBlock);
    if(!scene)return;renderStorySceneCard(card,scene);
    card.addEventListener("click",()=>editStorySceneBlock(scene,card,active,scheduleChapterSave,renderSceneNav,pItems("Локация"),pItems("Персонаж")));
   });
   editor.querySelectorAll("[data-story-block]").forEach(card=>{
    const block=(active.storyBlocks||[]).find(x=>x.id===card.dataset.storyBlock);
    if(!block)return;
    renderStoryConversationCard(card,block);
    card.addEventListener("click",()=>editStoryConversationBlock(block,card,active,scheduleChapterSave,pItems("Персонаж")));
   });
   const notes=h("textarea",{className:"story-textarea story-notes",value:active.description||"",placeholder:"Заметки к этой главе…",hidden:true});
   const format=h("div",{className:"story-toolbar"});
   let savedEditorRange=null;
   const rememberEditorRange=()=>{
    const selection=window.getSelection();
    if(selection&&selection.rangeCount){const range=selection.getRangeAt(0);if(editor.contains(range.startContainer)&&editor.contains(range.endContainer))savedEditorRange=range.cloneRange();}
   };
   const restoreEditorRange=()=>{
    editor.focus();
    const selection=window.getSelection();
    if(!selection)return null;
    let range=savedEditorRange&&editor.contains(savedEditorRange.startContainer)&&editor.contains(savedEditorRange.endContainer)?savedEditorRange.cloneRange():null;
    if(!range){range=document.createRange();range.selectNodeContents(editor);range.collapse(false);}
    selection.removeAllRanges();selection.addRange(range);return range;
   };
   const insertAtEditorCursor=node=>{
    const selection=window.getSelection();let range=restoreEditorRange();
    if(!selection||!range){editor.append(node);return;}
    range.deleteContents();range.insertNode(node);
    const spacer=document.createElement("p");spacer.append(document.createElement("br"));
    range.setStartAfter(node);range.collapse(true);range.insertNode(spacer);
    range.setStart(spacer,0);range.collapse(true);
    selection.removeAllRanges();selection.addRange(range);savedEditorRange=range.cloneRange();
   };
   ["keyup","mouseup","input","touchend"].forEach(event=>editor.addEventListener(event,rememberEditorRange));
   format.addEventListener("mousedown",event=>{if(event.target.closest("button")){rememberEditorRange();event.preventDefault();}});

   const sceneNav=h("div",{className:"story-scene-nav"});
   const sceneOrder=()=>[...editor.querySelectorAll("[data-scene-block]")].map(card=>(active.sceneBlocks||[]).find(x=>x.id===card.dataset.sceneBlock)).filter(Boolean);
   const renderSceneNav=()=>{
    const ordered=sceneOrder();sceneNav.replaceChildren();
    const heading=h("div",{className:"story-scene-nav-head"},h("b",{},"Сцены главы"),h("small",{},ordered.length+" шт."));
    sceneNav.append(heading);
    if(!ordered.length){sceneNav.append(h("small",{className:"story-scene-nav-empty"},"Добавь сцену кнопкой «＋ Сцена», чтобы быстро переходить между частями главы."));return;}
    ordered.forEach((scene,index)=>{
     const card=editor.querySelector('[data-scene-block="'+scene.id+'"]');
     const row=h("div",{className:"story-scene-nav-row"});
     const jump=btn((index+1)+". "+(scene.title||"Новая сцена"),()=>{card?.scrollIntoView({behavior:"smooth",block:"center"});card?.classList.add("story-scene-focus");setTimeout(()=>card?.classList.remove("story-scene-focus"),1200);},"ghost story-scene-jump");
     const up=btn("↑",()=>moveScene(index,-1),"ghost story-scene-move");
     const down=btn("↓",()=>moveScene(index,1),"ghost story-scene-move");
     const edit=btn("✎",()=>card&&editStorySceneBlock(scene,card,active,scheduleChapterSave,renderSceneNav,pItems("Локация"),pItems("Персонаж")),"ghost story-scene-move");
     const remove=btn("×",()=>{
      if(!confirm("Удалить разделитель этой сцены? Текст и переписки останутся в главе."))return;
      card?.remove();active.sceneBlocks=(active.sceneBlocks||[]).filter(x=>x.id!==scene.id);
      scheduleChapterSave();renderSceneNav();
     },"ghost story-scene-remove");
     up.disabled=index===0;down.disabled=index===ordered.length-1;
     row.append(jump,up,down,edit,remove);sceneNav.append(row);
    });
   };
   const moveScene=(index,delta)=>{
    const cards=[...editor.querySelectorAll("[data-scene-block]")],target=index+delta;
    if(target<0||target>=cards.length)return;
    const earlier=cards[Math.min(index,target)],later=cards[Math.max(index,target)];
    const nextScene=[...cards].find(card=>card!==later&&later.compareDocumentPosition(card)&Node.DOCUMENT_POSITION_FOLLOWING);
    const anchor=document.createComment("scene-swap");editor.insertBefore(anchor,earlier);
    const earlierPart=document.createDocumentFragment(),laterPart=document.createDocumentFragment();
    let node=earlier;
    while(node&&node!==later){const following=node.nextSibling;earlierPart.append(node);node=following;}
    node=later;
    while(node&&node!==nextScene){const following=node.nextSibling;laterPart.append(node);node=following;}
    editor.insertBefore(laterPart,anchor);editor.insertBefore(earlierPart,anchor.nextSibling);anchor.remove();
    scheduleChapterSave();renderSceneNav();
   };

   const addStoryConversation=()=>{
    const kind=h("select",{},new Option("Личная переписка","direct"),new Option("Групповая переписка","group"),new Option("Пост в канале","channel"));
    const participants=h("input",{placeholder:"Участники (необязательно)",maxLength:300});
    const date=h("input",{type:"text",placeholder:"Дата и время (необязательно)",maxLength:80});
    const heading=h("input",{placeholder:"Название блока (необязательно)",maxLength:100});
    let composer=buildStoryMessageComposer("",kind.value,pItems("Персонаж"));
    const host=h("div",{className:"story-message-composer-host"},composer.element);
    kind.addEventListener("change",()=>{composer=buildStoryMessageComposer("",kind.value,pItems("Персонаж"));host.replaceChildren(composer.element);});
    const hint=h("small",{className:"project-form-hint"},"Выбирай персонажа для каждого сообщения или введи имя вручную. Для канала укажи автора и текст публикации.");
    modal("Вставить в главу · переписка или пост",
      h("label",{},"Тип блока",kind),h("label",{},"Участники",participants),
      h("label",{},"Дата и время",date),h("label",{},"Заголовок",heading),
      h("label",{},"Сообщения / публикация",host),hint,
      btn("Вставить в текст главы",run(async()=>{
       const text=composer.getText();if(!text.trim())return alert("Добавь хотя бы одно сообщение или текст публикации");
       const blockId="story-"+Date.now()+"-"+Math.random().toString(36).slice(2,7);
       const block={id:blockId,kind:kind.value,participants:participants.value.trim()||composer.getAuthors().join(", "),date:date.value.trim(),title:heading.value.trim(),text};
       const card=document.createElement("div");card.dataset.storyBlock=blockId;renderStoryConversationCard(card,block);
       card.addEventListener("click",()=>editStoryConversationBlock(block,card,active,scheduleChapterSave,pItems("Персонаж")));
       insertAtEditorCursor(card);active.storyBlocks=[...(active.storyBlocks||[]),block];
       dlg.close();scheduleChapterSave();
      }))
    );
   };
   const addStoryScene=()=>{
    const scene={id:"scene-"+Date.now()+"-"+Math.random().toString(36).slice(2,7),title:"Новая сцена",location:"",time:"",pov:""};
    const card=document.createElement("div");renderStorySceneCard(card,scene);
    card.addEventListener("click",()=>editStorySceneBlock(scene,card,active,scheduleChapterSave,renderSceneNav,pItems("Локация"),pItems("Персонаж")));
    insertAtEditorCursor(card);
    active.sceneBlocks=[...(active.sceneBlocks||[]),scene];scheduleChapterSave();renderSceneNav();editStorySceneBlock(scene,card,active,scheduleChapterSave,renderSceneNav,pItems("Локация"),pItems("Персонаж"));
   };
   format.append(btn("＋ Сцена",addStoryScene,"ghost story-insert-block"));
   format.append(btn("＋ Переписка / пост",addStoryConversation,"ghost story-insert-block"));
   [["Ж","bold"],["К","italic"],["П","underline"],["H1","formatBlock","h1"],["H2","formatBlock","h2"],["•","insertUnorderedList"],["1.","insertOrderedList"]].forEach(([label,cmd,arg])=>format.append(btn(label,()=>{restoreEditorRange();document.execCommand(cmd,false,arg||null);rememberEditorRange();scheduleChapterSave();},"ghost")));
   const tabs=h("div",{className:"story-tabs"});let mode="Текст";
   const saveState=h("small",{className:"story-save-state"},"Все изменения сохранены");
   const count=h("small",{className:"story-counter"},"Слов: "+storyWordCount(editor.innerText)+" · Символов: "+editor.innerText.length);
   const updateCount=()=>count.textContent="Слов: "+storyWordCount(editor.innerText)+" · Символов: "+editor.innerText.length;
   const save=async()=>{
    clearTimeout(chapterSaveTimer);saveState.textContent="Сохранение…";
    const data={title:title.value.trim()||"Без названия",content:sanitizeStoryHtml(editor.innerHTML),description:notes.value,storyBlocks:active.storyBlocks||[],sceneBlocks:active.sceneBlocks||[],updatedAt:serverTimestamp()};
    try{
     suppressAuthorSnapshotRender=true;
     await updateDoc(doc(db,"universeItems",active.id),data);
     await updateDoc(doc(db,"universes",universe.id),{updatedAt:serverTimestamp()});
     saveState.textContent="Сохранено";
    }catch(e){suppressAuthorSnapshotRender=false;saveState.textContent="Ошибка сохранения";fail(e);}
   };
   const scheduleChapterSave=()=>{saveState.textContent="Есть несохранённые изменения…";updateCount();clearTimeout(chapterSaveTimer);chapterSaveTimer=setTimeout(save,900);};
   title.addEventListener("input",scheduleChapterSave);editor.addEventListener("input",scheduleChapterSave);notes.addEventListener("input",scheduleChapterSave);
   const setMode=m=>{mode=m;tabs.replaceChildren(btn("Текст",()=>setMode("Текст"),mode==="Текст"?"selected":"ghost"),btn("Заметки",()=>setMode("Заметки"),mode==="Заметки"?"selected":"ghost"));format.hidden=mode!=="Текст";editor.hidden=mode!=="Текст";notes.hidden=mode!=="Заметки";};
   setMode(mode);
   renderSceneNav();
   center.append(h("div",{className:"story-editor-head"},title,saveState),tabs,format,sceneNav,editor,notes,h("div",{className:"story-editor-footer"},count,btn("Сохранить сейчас",run(save),"ghost")));
  }else center.append(h("p",{},"Пока нет глав"),btn("＋ Новая глава",()=>editPItem(null,"Глава")));
  const quick=h("aside",{className:"story-quick-panel"},h("b",{},"Материалы проекта"));
  const quickCats=["Персонажи","Переписки","Локации","Связи","Галерея","Заметки"];
  quickCats.forEach(x=>quick.append(btn(x,()=>{selectedQuickCategory=x;renderAuthorPage();},selectedQuickCategory===x?"selected":"ghost")));
  const quickMap={"Персонажи":"Персонаж","Локации":"Локация","Связи":"Связь","Заметки":"Заметка","Переписки":"Переписка"};
  const quickCat=quickMap[selectedQuickCategory];
  if(quickCat){
   const list=pItems(quickCat);
   if(list.length)list.forEach(item=>quick.append(btn(item.title,()=>editPItem(item,quickCat),"ghost")));
   else quick.append(h("small",{},"В этом разделе пока нет материалов"));
  }else quick.append(h("small",{},"Галерея персонажей появится в разделе «Персонажи»."));
  page.replaceChildren(head,hero,top,h("div",{className:"story-workspace"},left,center,quick));
  if(pendingLocationSearch&&active?.id===pendingLocationSearch.chapterId){
   const target=pendingLocationSearch;pendingLocationSearch=null;
   setTimeout(()=>{const root=$("authorPage")?.querySelector(".story-rich-editor");if(!root||!target.term)return;const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);let node,foundNode=null,foundAt=-1;while((node=walker.nextNode())){const at=node.nodeValue.toLocaleLowerCase("ru").indexOf(target.term.toLocaleLowerCase("ru"));if(at>=0){foundNode=node;foundAt=at;break;}}if(foundNode){const range=document.createRange();range.setStart(foundNode,foundAt);range.setEnd(foundNode,foundAt+target.term.length);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);foundNode.parentElement?.scrollIntoView({behavior:"smooth",block:"center"});}},180);
  }
  return;
 }
 if(selectedUniverseCategory==="Персонажи"){
 const people=pItems("Персонаж"),rels=pItems("Связь"),edges=people.flatMap((person,index)=>people.slice(index+1).map(other=>characterRelationBetween(person.id,other.id)).filter(Boolean)),search=h("input",{className:"project-character-search",placeholder:"⌕ Поиск персонажа…"}),sort=h("select",{className:"project-character-sort"},new Option("По имени","name"),new Option("Сначала новые","newest"),new Option("Больше связей","relations"),new Option("По возрасту","age")),strip=h("div",{className:"project-character-strip"}),grid=h("div",{className:"project-people-grid"});
 const displayName=p=>p.characterId&&chars[p.characterId]?.name||p.title||"Персонаж";
 const draw=()=>{
  const filtered=people.filter(p=>displayName(p).toLocaleLowerCase("ru").includes(search.value.toLocaleLowerCase("ru")));
  filtered.sort((a,b)=>{if(sort.value==="newest")return (b.createdAt?.seconds||0)-(a.createdAt?.seconds||0);if(sort.value==="relations")return edges.filter(r=>r.firstCharacter===b.id||r.secondCharacter===b.id).length-edges.filter(r=>r.firstCharacter===a.id||r.secondCharacter===a.id).length;if(sort.value==="age")return Number(profileValue(b.characterId?chars[b.characterId]:null,"age")||0)-Number(profileValue(a.characterId?chars[a.characterId]:null,"age")||0);return displayName(a).localeCompare(displayName(b),"ru");});
  strip.replaceChildren(...filtered.map(p=>{const linked=p.characterId?chars[p.characterId]:null;const card=h("button",{type:"button",className:"project-character-strip-item",onclick:()=>openProjectCharacter(p)},linked?.avatar?h("img",{src:linked.avatar,alt:""}):h("span",{},linked?.avatarEmoji||"♙"),h("b",{},displayName(p)));return card;}));
  grid.replaceChildren(...filtered.map(p=>{
   const linked=p.characterId?chars[p.characterId]:null;
   const count=edges.filter(r=>r.firstCharacter===p.id||r.secondCharacter===p.id).length;
   const personNames=[displayName(p),linked?.name].filter(Boolean).map(x=>String(x).toLocaleLowerCase("ru"));
   const conversationsCount=pItems("Глава").reduce((total,chapter)=>total+(chapter.storyBlocks||[]).filter(block=>{const participants=Array.isArray(block.participants)?block.participants.map(value=>String(value?.name||value||"")).join(" "):String(block.participants||"");const searchable=[participants,block.title,block.text,block.author].join(" ").toLocaleLowerCase("ru");return personNames.some(personName=>searchable.includes(personName));}).length,0);
   const locationCount=pItems("Локация").filter(location=>(location.locationCharacters||[]).some(entry=>entry.characterId===p.id)).length;
   const pic=linked?.avatar?h("img",{className:"project-person-avatar",src:linked.avatar,alt:""}):h("div",{className:"project-person-avatar"},linked?.avatarEmoji||"♙");
   const card=h("button",{type:"button",className:"project-person-card project-person-card-pdf",title:"Открыть анкету персонажа: "+displayName(p),onclick:()=>openProjectCharacter(p)},pic,h("span",{className:"project-person-card-copy"},h("b",{},displayName(p))));
   return card;
  }));
 };
 search.oninput=draw;sort.onchange=draw;draw();
 const graph=h("section",{className:"project-relationship-graph"},h("h3",{},"Общая карта отношений"),h("p",{},"Одна связь соединяет двух персонажей. Тип отношений и заметки обновляются одновременно в обеих анкетах."));
 const network=h("div",{className:"project-character-network"});
 const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");svg.setAttribute("viewBox","0 0 1000 640");svg.setAttribute("preserveAspectRatio","xMidYMid meet");svg.setAttribute("class","project-character-network-lines");
 const positions=new Map();
 people.forEach((person,index)=>{const angle=(Math.PI*2*index/Math.max(people.length,1))-Math.PI/2;positions.set(person.id,{x:500+Math.cos(angle)*360,y:320+Math.sin(angle)*235});});
 edges.forEach(r=>{
  const p=positions.get(r.firstCharacter),q=positions.get(r.secondCharacter);if(!p||!q)return;
  const line=document.createElementNS("http://www.w3.org/2000/svg","line");line.setAttribute("x1",p.x);line.setAttribute("y1",p.y);line.setAttribute("x2",q.x);line.setAttribute("y2",q.y);line.setAttribute("class","project-character-network-edge");line.style.pointerEvents="stroke";line.style.cursor="pointer";line.addEventListener("click",()=>openCharacterRelationEditor(r.firstCharacter,r.secondCharacter));svg.append(line);
  const label=document.createElementNS("http://www.w3.org/2000/svg","text");label.setAttribute("x",(p.x+q.x)/2);label.setAttribute("y",(p.y+q.y)/2-8);label.setAttribute("class","project-character-network-label");label.textContent=r.secondType?(r.firstType||"Знакомство")+" ↔ "+r.secondType:(r.firstType||"Связь")+" →";svg.append(label);
 });
 network.append(svg);
 people.forEach(person=>{
  const pos=positions.get(person.id),linked=person.characterId?chars[person.characterId]:null;
  const node=h("button",{type:"button",className:"project-character-network-node",style:"left:"+(pos.x/10)+"%;top:"+(pos.y/6.4)+"%",onclick:()=>openProjectCharacter(person)},linked?.avatar?h("img",{src:linked.avatar,alt:""}):h("span",{},linked?.avatarEmoji||"♙"),h("b",{},displayName(person)));
  network.append(node);
 });
 if(!people.length)network.append(h("p",{},"Добавь персонажей, чтобы построить карту."));
 const addRelation=btn("＋ Добавить связь",()=>{
  const first=h("select",{},new Option("Первый персонаж",""),...people.map(p=>new Option(displayName(p),p.id)));
  const second=h("select",{},new Option("Второй персонаж",""),...people.map(p=>new Option(displayName(p),p.id)));
  modal("Создать связь",h("label",{},"Первый персонаж",first),h("label",{},"Второй персонаж",second),btn("Настроить отношения",()=>{if(!first.value||!second.value||first.value===second.value)return alert("Выбери двух разных персонажей");dlg.close();openCharacterRelationEditor(first.value,second.value);},"primary"));
 },"primary");
 graph.append(addRelation,network);
 const compareHeight=()=>{
  const rows=people.map(person=>{const linked=person.characterId?chars[person.characterId]:null;const raw=profileValue(linked,"height")||"";const match=String(raw).replace(",",".").match(/[0-9]+(?:\.[0-9]+)?/);return{name:displayName(person),height:match?Number(match[0]):0,raw:String(raw||"")};}).filter(x=>x.height>0);
  if(!rows.length){modal("Сравнение роста",h("p",{},"Заполни рост в анкетах персонажей."));return;}
  const max=Math.max(...rows.map(x=>x.height)),chart=h("div",{className:"project-height-chart"});
  rows.sort((a,b)=>b.height-a.height).forEach(row=>chart.append(h("div",{className:"project-height-row"},h("div",{className:"project-height-label"},h("b",{},row.name),h("small",{},row.raw)),h("div",{className:"project-height-track"},h("span",{style:"width:"+Math.max(4,row.height/max*100)+"%"})))));
  modal("Сравнение роста персонажей",chart);
 };
 page.replaceChildren(head,hero,top,h("div",{className:"project-section-actions project-character-actions"},search,sort,btn("↕ Сравнить рост",compareHeight),btn("＋ Персонаж",()=>{try{editProjectCharacterProfile(null);}catch(error){console.error("Не удалось открыть создание персонажа",error);fail(error);}},"primary")),h("div",{className:"project-character-grid-heading"},h("b",{},"Персонажи"),h("small",{},people.length+" персонажей")),grid,graph);return;
 }
 if(selectedUniverseCategory==="Инструменты"){
  const chapters=pItems("Глава"),people=pItems("Персонаж"),locations=pItems("Локация");
  const conversations=chapters.reduce((sum,ch)=>sum+(ch.storyBlocks||[]).length,0);
  const plain=value=>{const box=document.createElement("div");box.innerHTML=String(value||"");return box.textContent||"";};
  const words=chapters.reduce((sum,ch)=>sum+storyWordCount(plain(ch.content)),0);
  const completed=chapters.filter(ch=>storyWordCount(plain(ch.content))>0).length;
  const percent=chapters.length?Math.round(completed/chapters.length*100):0;
  const metrics=[["Слова",words.toLocaleString("ru-RU")],["Главы",chapters.length],["Персонажи",people.length],["Локации",locations.length],["Переписки",conversations],["Заполнено глав",percent+"%"]];
  const cards=h("div",{className:"project-stat-grid"},...metrics.map(([label,value])=>h("article",{className:"project-stat-card"},h("small",{},label),h("b",{},String(value)))));
  const activity=h("section",{className:"project-activity-card"},h("div",{className:"project-section-heading"},h("b",{},"Активность за 7 дней"),h("small",{},"По последним изменениям материалов")));
  const today=new Date();today.setHours(0,0,0,0);
  const days=Array.from({length:7},(_,i)=>{const d=new Date(today);d.setDate(today.getDate()-6+i);const count=universeItems.filter(item=>{const ts=item.updatedAt?.seconds||item.createdAt?.seconds;if(!ts)return false;const dt=new Date(ts*1000);dt.setHours(0,0,0,0);return dt.getTime()===d.getTime();}).length;return {label:d.toLocaleDateString("ru-RU",{weekday:"short"}),count};});
  const maxActivity=Math.max(1,...days.map(d=>d.count));
  activity.append(h("div",{className:"project-activity-bars"},...days.map(d=>h("div",{className:"project-activity-day"},h("div",{className:"project-activity-track"},h("span",{className:"project-activity-fill",style:"height:"+Math.max(d.count?8:2,Math.round(d.count/maxActivity*100))+"%"})),h("b",{},String(d.count)),h("small",{},d.label)))));
  const progress=h("section",{className:"project-progress-card"},h("div",{className:"project-section-heading"},h("b",{},"Прогресс написания"),h("strong",{},percent+"%")),h("div",{className:"project-progress-track"},h("span",{style:"width:"+percent+"%"})),h("small",{},completed+" из "+chapters.length+" глав содержат текст"));
  const tabs=[["Статистика","▥"],["Мудборд","▧"],["Хронология","◷"],["Глоссарий","Aa"],["Предметы","◇"]];
  let activeTool="Статистика";
  const nav=h("div",{className:"project-tool-tabs"});
  const body=h("div",{className:"project-tool-body"});
  const toolMap={"Мудборд":"Вдохновение","Хронология":"Событие","Глоссарий":"Термин","Предметы":"Предмет"};
  const draw=()=>{
   nav.replaceChildren(...tabs.map(([name,ico])=>btn(ico+" "+name,()=>{activeTool=name;draw();},activeTool===name?"selected":"ghost")));
   body.replaceChildren();
   if(activeTool==="Статистика"){
    const recent=[...universeItems].sort((a,b)=>(b.updatedAt?.seconds||b.createdAt?.seconds||0)-(a.updatedAt?.seconds||a.createdAt?.seconds||0)).slice(0,5);
    const recentBox=h("section",{className:"project-recent-card"},h("b",{},"Недавно изменённое"));
    if(recent.length)recent.forEach(item=>recentBox.append(h("div",{className:"project-recent-row"},h("span",{},item.title),h("small",{},item.category||"Материал"))));else recentBox.append(h("small",{},"Пока нет материалов"));
    body.append(cards,activity,progress,recentBox);return;
   }
   const cat=toolMap[activeTool],items=pItems(cat);
   const actions=h("div",{className:"project-section-actions"},h("p",{},activeTool==="Мудборд"?"Собирай визуальные референсы и атмосферу истории.":activeTool==="Хронология"?"Генерируй сюжетные зацепки и объединяй события в последовательности.":activeTool==="Глоссарий"?"Храни термины, имена, названия и правила мира.":"Каталог важных предметов, их владельцев и истории."));
   if(activeTool==="Хронология"){actions.append(btn("✦ Генератор событий",()=>openProjectEventGenerator()),btn("＋ Цепочка событий",()=>openEventChainManager(items)));}
   actions.append(btn("＋ Добавить",()=>editProjectToolItem(null,cat)));body.append(actions);
   if(!items.length){body.append(h("div",{className:"author-empty"},h("b",{},"Пока пусто"),h("p",{},"Добавь первую запись — она сохранится в этом проекте.")));return;}
   if(activeTool==="Мудборд"){
    const grid=h("div",{className:"project-moodboard"});
    items.forEach(item=>grid.append(h("article",{className:"project-mood-card"},item.content&&item.content.startsWith("data:image/")?h("img",{src:item.content,alt:item.title}):h("div",{className:"project-mood-placeholder"},"▧"),h("b",{},item.title),h("p",{},item.description||""),h("div",{className:"project-card-actions"},btn("Изменить",()=>editProjectToolItem(item,cat),"ghost"),btn("Удалить",()=>pDelete(item),"ghost")))));
    body.append(grid);
   }else if(activeTool==="Хронология"){
    const sorted=[...items].sort((a,b)=>(a.eventDate||"").localeCompare(b.eventDate||"")||(Number(a.chainOrder||0)-Number(b.chainOrder||0)));
    const timeline=h("div",{className:"project-timeline"}),chains=new Map();
    sorted.forEach(item=>{const key=item.chainName||"Отдельные события";if(!chains.has(key))chains.set(key,[]);chains.get(key).push(item);});
    [...chains.entries()].forEach(([name,events])=>{
     events.sort((a,b)=>(Number(a.chainOrder||999999)-Number(b.chainOrder||999999))||(a.eventDate||"").localeCompare(b.eventDate||""));
     const group=h("section",{className:"project-event-chain"},h("div",{className:"project-event-chain-heading"},h("b",{},name),h("small",{},events.length+" событий")));
     events.forEach((item,index)=>{
      const move=delta=>run(async()=>{const target=index+delta;if(target<0||target>=events.length)return;const other=events[target];await Promise.all([updateDoc(doc(db,"universeItems",item.id),{chainOrder:target+1,updatedAt:serverTimestamp()}),updateDoc(doc(db,"universeItems",other.id),{chainOrder:index+1,updatedAt:serverTimestamp()})]);});
      const controls=item.chainName?[btn("↑",()=>move(-1),"ghost project-event-move"),btn("↓",()=>move(1),"ghost project-event-move")]:[];
      group.append(h("article",{className:"project-timeline-event"},h("span",{className:"project-event-order"},item.chainName?String(item.chainOrder||index+1):"•"),h("time",{},item.eventDate?new Date(item.eventDate+"T00:00:00").toLocaleDateString("ru-RU"):"Дата не указана"),h("div",{},h("b",{},item.title),h("p",{},item.description||item.content||""),item.chapterName?h("small",{},"Глава: "+item.chapterName):null,h("div",{className:"project-event-actions"},...controls,btn("Изменить",()=>editProjectToolItem(item,cat),"ghost"),btn("Удалить",()=>pDelete(item),"ghost")))));
     });
     timeline.append(group);
    });
    body.append(timeline);
   }else{
    const list=h("div",{className:"project-tool-list"});
    items.forEach(item=>{
     const history=cat==="Предмет"?(item.ownershipHistory||[]):[];
     const historyBox=history.length?h("div",{className:"project-item-history"},h("b",{},"История владения"),...history.slice().sort((a,b)=>(b.date||"").localeCompare(a.date||"")).map(entry=>h("div",{className:"project-item-history-row"},h("small",{},entry.date||"Дата не указана"),h("span",{},(entry.from||"Неизвестно")+" → "+(entry.to||"Неизвестно")),entry.note?h("p",{},entry.note):null))):null;
     list.append(h("article",{className:"project-tool-card"},h("div",{},h("b",{},item.title),h("p",{},item.description||""),item.ownerName?h("small",{},"Текущий владелец: "+item.ownerName):null,item.content?h("p",{className:"project-tool-detail"},item.content):null,item.chapterName?h("small",{},"Глава: "+item.chapterName):null,historyBox),h("div",{className:"project-card-actions"},btn("Изменить",()=>editProjectToolItem(item,cat),"ghost"),...(cat==="Предмет"?[btn("↔ Передать",()=>addItemOwnershipEvent(item),"ghost")]:[]),btn("Удалить",()=>pDelete(item),"ghost"))));
    });
    body.append(list);
   }
  };
  draw();page.replaceChildren(head,hero,top,nav,body);return;
 }
 if(selectedUniverseCategory==="Заметки"){
  const sourceNames={"Глава":"Сюжет","Персонаж":"Персонажи","Связь":"Персонажи","История связи":"Персонажи","Переписка":"Переписки","Переписки":"Переписки","Локация":"Локации","Заметка":"Заметки","Вдохновение":"Инструменты","Событие":"Инструменты","Термин":"Инструменты","Предмет":"Инструменты","Цепочка":"Инструменты","work":"Сюжет","character":"Персонажи","chat":"Переписки"};
  const notes=universeItems.flatMap(item=>{
   const section=sourceNames[item.category]||sourceNames[item.type]||"Другие";
   const body=(item.category==="Заметка"?(item.content||item.description):(item.description||"")).trim();
   return body?[{...item,noteBody:body,sourceSection:section}]:[];
  }).sort((a,b)=>(b.updatedAt?.seconds||b.createdAt?.seconds||0)-(a.updatedAt?.seconds||a.createdAt?.seconds||0));
  let filter="Все";
  const filters=["Все","Сюжет","Персонажи","Переписки","Локации","Заметки","Инструменты","Другие"];
  const list=h("div",{className:"project-notes-list"});
  const chips=h("div",{className:"project-notes-filters"});
  const draw=()=>{list.replaceChildren();const visible=notes.filter(n=>filter==="Все"||n.sourceSection===filter);
   if(!visible.length){list.append(h("div",{className:"author-empty"},h("b",{},"Заметок пока нет"),h("p",{},"Текст из поля «Заметки» или «Описание» в любом разделе автоматически появится здесь.")));return;}
   visible.forEach(n=>{const stamp=n.updatedAt?.seconds||n.createdAt?.seconds;list.append(h("article",{className:"project-note-card"},h("div",{className:"project-note-meta"},h("span",{},n.sourceSection),h("small",{},stamp?new Date(stamp*1000).toLocaleDateString("ru-RU"):"")),h("b",{},n.title),h("p",{},n.noteBody),h("div",{className:"project-note-actions"},btn("Открыть источник",()=>{const dest=n.category==="Глава"?"Сюжет":n.category==="Персонаж"||n.category==="Связь"||n.category==="История связи"?"Персонажи":n.category==="Локация"?"Локации":n.category==="Заметка"?"Заметки":["Вдохновение","Событие","Термин","Предмет","Цепочка"].includes(n.category)?"Инструменты":"Переписки";selectedUniverseCategory=dest;if(n.category==="Глава")selectedChapterId=n.id;renderAuthorPage();if(n.category==="История связи"){const relation=pItems("Связь").find(r=>r.id===n.relationId);if(relation)openRelationHistory(relation);else editPItem(n,"История связи");}else if(n.category!=="Глава"){if(["Вдохновение","Событие","Термин","Предмет"].includes(n.category))editProjectToolItem(n,n.category);else editPItem(n,n.category);}},"ghost"),btn("Редактировать заметку",()=>{if(["Вдохновение","Событие","Термин","Предмет"].includes(n.category))editProjectToolItem(n,n.category);else editPItem(n,n.category);},"ghost"))));});
  };
  filters.forEach(f=>chips.append(btn(f,()=>{filter=f;chips.querySelectorAll("button").forEach(b=>b.classList.toggle("selected",b.textContent===f));draw();},f==="Все"?"selected":"ghost")));
  draw();
  page.replaceChildren(head,hero,top,h("div",{className:"project-section-actions"},btn("＋ Новая заметка",()=>editPItem(null,"Заметка"))),chips,list);return;
 }
 if(selectedUniverseCategory==="Локации"){
  const locations=pItems("Локация"),chapters=pItems("Глава"),search=h("input",{className:"project-conversation-search",placeholder:"Поиск локаций…"}),grid=h("div",{className:"project-location-grid"}),map=h("div",{className:"project-location-map"}),detail=h("div",{className:"project-location-selected"});
  let selectedPin=null,connectFrom=null;
  const locate=loc=>{selectedPin=loc;draw();};
  const saveLocation=async(loc,patch)=>{await updateDoc(doc(db,"universeItems",loc.id),{...patch,updatedAt:serverTimestamp()});Object.assign(loc,patch);};
  const draw=()=>{
   const q=search.value.trim().toLocaleLowerCase("ru"),found=locations.filter(loc=>[loc.title,loc.hashtag,loc.city,loc.address,loc.description].join(" ").toLocaleLowerCase("ru").includes(q));
   grid.replaceChildren();
   found.forEach(loc=>{
    const linked=(loc.chapterIds||[]).map(id=>chapters.find(ch=>ch.id===id)).filter(Boolean);
    const card=h("article",{className:"project-location-card"},loc.cover?h("img",{className:"project-location-card-cover",src:loc.cover,alt:""}):null,h("div",{className:"project-location-card-top"},h("b",{},loc.title),h("code",{},loc.hashtag||"#без_тега")),h("small",{className:"project-location-card-kind"},[loc.locationCategory,loc.locationType].filter(Boolean).join(" · ")),h("p",{},loc.description||"Описание пока не добавлено"),h("small",{},[loc.city,loc.country].filter(Boolean).join(", ")),h("small",{},linked.length?"Главы: "+linked.map(ch=>ch.title).join(", "):"Нет связанных глав"),h("div",{className:"project-card-actions"},btn("На доске",()=>locate(loc),"ghost"),btn("Открыть",()=>editPItem(loc,"Локация"),"ghost"),btn("Удалить",()=>{if(selectedPin?.id===loc.id)selectedPin=null;pDelete(loc);},"ghost")));
    grid.append(card);
   });
   map.replaceChildren(h("div",{className:"project-location-map-title"},h("div",{},h("b",{},"Моё пространство"),h("small",{},"Перетаскивай карточки. Выбери две локации, чтобы связать их.")),btn("＋ Добавить локацию",()=>editPItem(null,"Локация"))));
   const canvas=h("div",{className:"project-location-map-canvas project-location-space-board"});
   const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");svg.setAttribute("class","project-location-links");svg.setAttribute("viewBox","0 0 1000 600");svg.setAttribute("preserveAspectRatio","none");
   locations.forEach(loc=>(loc.connections||[]).filter(link=>locations.some(x=>x.id===link.targetId)&&loc.id<link.targetId).forEach(link=>{
    const target=locations.find(x=>x.id===link.targetId),x1=Number(loc.mapX??50)*10,y1=Number(loc.mapY??50)*6,x2=Number(target.mapX??50)*10,y2=Number(target.mapY??50)*6;
    const line=document.createElementNS("http://www.w3.org/2000/svg","line");line.setAttribute("x1",x1);line.setAttribute("y1",y1);line.setAttribute("x2",x2);line.setAttribute("y2",y2);line.setAttribute("class","project-location-link-line");svg.append(line);
    const text=document.createElementNS("http://www.w3.org/2000/svg","text");text.setAttribute("x",(x1+x2)/2);text.setAttribute("y",(y1+y2)/2-8);text.setAttribute("class","project-location-link-label");text.textContent=link.minutes?link.minutes+" мин":"связь";svg.append(text);
   }));
   canvas.append(svg);
   canvas.addEventListener("dragover",event=>{event.preventDefault();event.dataTransfer.dropEffect="move";});
   canvas.addEventListener("drop",async event=>{event.preventDefault();const id=event.dataTransfer.getData("text/location-id"),moving=locations.find(x=>x.id===id);if(!moving)return;const rect=canvas.getBoundingClientRect(),x=Math.round(Math.max(0,Math.min(100,(event.clientX-rect.left)/rect.width*100))),y=Math.round(Math.max(0,Math.min(100,(event.clientY-rect.top)/rect.height*100)));try{await saveLocation(moving,{mapX:x,mapY:y});selectedPin=moving;draw();}catch(e){fail(e);}});
   locations.forEach(loc=>{
    const active=selectedPin?.id===loc.id,chosen=connectFrom===loc.id;
    const card=h("article",{className:"project-location-space-card"+(active?" active":"")+(chosen?" connect-source":""),draggable:"true",style:"left:"+Math.max(3,Math.min(83,Number(loc.mapX??50)-8))+"%;top:"+Math.max(3,Math.min(78,Number(loc.mapY??50)-5))+"%"},h("small",{},"⌖ ЛОКАЦИЯ"),h("b",{},loc.title),h("span",{},loc.address||[loc.city,loc.country].filter(Boolean).join(", ")||loc.locationCategory||"Место проекта"));
    card.addEventListener("click",()=>{if(connectFrom&&connectFrom!==loc.id){const first=locations.find(x=>x.id===connectFrom);const minutes=prompt("Сколько минут занимает путь между «"+first.title+"» и «"+loc.title+"»?","10");if(minutes!==null){const value=Math.max(0,Number(minutes)||0);const aLinks=(first.connections||[]).filter(x=>x.targetId!==loc.id),bLinks=(loc.connections||[]).filter(x=>x.targetId!==first.id);Promise.all([saveLocation(first,{connections:[...aLinks,{targetId:loc.id,minutes:value}]}),saveLocation(loc,{connections:[...bLinks,{targetId:first.id,minutes:value}]})]).then(()=>{connectFrom=null;selectedPin=loc;draw();}).catch(fail);return;}connectFrom=null;}else if(connectFrom===loc.id)connectFrom=null;else{selectedPin=loc;}draw();});
    card.addEventListener("dragstart",event=>{event.dataTransfer.setData("text/location-id",loc.id);event.dataTransfer.effectAllowed="move";});
    card.addEventListener("dragover",event=>event.preventDefault());
    canvas.append(card);
   });
   if(!locations.length)canvas.append(h("div",{className:"project-location-space-empty"},h("b",{},"Пока здесь пусто"),h("p",{},"Добавь первую локацию, чтобы начать заполнять пространство проекта."),btn("＋ Создать локацию",()=>editPItem(null,"Локация"))));
   map.append(canvas);
   const actions=h("div",{className:"project-location-board-actions"},btn(connectFrom?"Отмена связи":"＋ Связать две локации",()=>{if(connectFrom){connectFrom=null;draw();return;}const chosen=selectedPin||locations[0];if(!chosen)return alert("Сначала создай локацию");connectFrom=chosen.id;alert("Теперь нажми на вторую локацию на доске.");draw();},"ghost"),h("small",{},"Для изменения связи выбери первую карточку, затем вторую."));
   map.append(actions);
   detail.replaceChildren();
   if(selectedPin){
    const loc=locations.find(x=>x.id===selectedPin.id)||selectedPin,linked=(loc.chapterIds||[]).map(id=>chapters.find(ch=>ch.id===id)).filter(Boolean),connections=(loc.connections||[]).map(x=>({...x,target:locations.find(y=>y.id===x.targetId)})).filter(x=>x.target);
    detail.append(h("div",{className:"project-location-selected-heading"},h("div",{},h("b",{},loc.title),h("code",{},loc.hashtag||"#без_тега")),h("small",{},loc.description||"Описание пока не добавлено")),
     h("p",{},[loc.locationCategory,loc.locationType,[loc.city,loc.country].filter(Boolean).join(", "),loc.address].filter(Boolean).join(" · ")),
     h("p",{},linked.length?"Упоминания в главах: "+linked.map(ch=>ch.title).join(", "):"Связанные главы пока не найдены."),
     h("div",{className:"project-location-connections"},h("b",{},"Связи с другими местами"),...(connections.length?connections.map(link=>h("div",{},link.target.title+" · "+(link.minutes||"—")+" мин",btn("×",run(async()=>{await Promise.all([saveLocation(loc,{connections:(loc.connections||[]).filter(x=>x.targetId!==link.targetId)}),saveLocation(link.target,{connections:(link.target.connections||[]).filter(x=>x.targetId!==loc.id)})]);draw();}),"ghost"))):[h("small",{},"Связей пока нет.")])) ,
     h("div",{className:"project-card-actions"},btn("Связать с другой локацией",()=>{connectFrom=loc.id;alert("Теперь нажми на вторую локацию на доске.");draw();}),btn("Редактировать",()=>editPItem(loc,"Локация"),"ghost"),btn("Снять выделение",()=>{selectedPin=null;draw();},"ghost")));
   }else detail.append(h("p",{className:"project-map-hint"},"Выбери карточку на пространственной доске, чтобы посмотреть подробности и связи."));
  };
  search.oninput=draw;draw();
  page.replaceChildren(head,hero,top,h("div",{className:"project-section-actions"},search),map,detail,grid);return;
 }
 const chapters=pItems("Глава").sort((a,b)=>(Number(a.order??999999)-Number(b.order??999999)) || ((a.createdAt?.seconds||0)-(b.createdAt?.seconds||0)));
 const embedded=chapters.flatMap(ch=>(ch.storyBlocks||[]).map(block=>({chapter:ch,block})));
 const typeNames={direct:"Личная переписка",group:"Групповая переписка",channel:"Пост в канале"};
 const search=h("input",{className:"project-conversation-search",placeholder:"Поиск по перепискам, участникам и главам…"});
 let filter="Все";
 const filters=["Все","Личные","Групповые","Каналы"];
 const list=h("div",{className:"project-conversation-index"});
 const draw=()=>{
  const q=search.value.trim().toLocaleLowerCase("ru");
  const visible=embedded.filter(({chapter,block})=>{
   const typeOk=filter==="Все"||(filter==="Личные"&&block.kind==="direct")||(filter==="Групповые"&&block.kind==="group")||(filter==="Каналы"&&block.kind==="channel");
   const text=[chapter.title,block.title,block.participants,block.text,typeNames[block.kind]].join(" ").toLocaleLowerCase("ru");
   return typeOk&&(!q||text.includes(q));
  });
  list.replaceChildren();
  if(!visible.length){list.append(h("div",{className:"author-empty"},h("b",{},"Пока нет встроенных переписок"),h("p",{},"Создай личную или групповую переписку либо пост прямо в редакторе нужной главы — здесь они появятся автоматически.")));return;}
  visible.forEach(({chapter,block})=>{
   const fullText=String(block.text||"");
   list.append(h("article",{className:"project-conversation-card project-embedded-index-card"},
    h("div",{className:"project-conversation-heading"},h("b",{},block.title||typeNames[block.kind]||"Переписка"),h("span",{className:"project-conversation-type"},typeNames[block.kind]||"Переписка")),
    h("small",{className:"project-form-hint"},"Глава: "+chapter.title),
    block.participants?h("small",{className:"project-conversation-participants"},block.participants):null,
    block.date?h("small",{className:"project-conversation-date"},block.date):null,
    h("p",{className:"project-conversation-preview"},fullText.slice(0,240)+(fullText.length>240?"…":"")),
    h("div",{className:"project-conversation-buttons"},btn("Открыть и изменить",()=>{
     selectedUniverseCategory="Сюжет";selectedChapterId=chapter.id;renderAuthorPage();
     setTimeout(()=>{const card=[...$("authorPage").querySelectorAll("[data-story-block]")].find(node=>node.dataset.storyBlock===block.id);if(card){card.scrollIntoView({behavior:"smooth",block:"center"});card.click();}},120);
    }))
   ));
  });
 };
 const filterBar=h("div",{className:"project-notes-filters"});
 filters.forEach(name=>filterBar.append(btn(name,()=>{filter=name;filterBar.querySelectorAll("button").forEach(b=>b.classList.toggle("selected",b.textContent===name));draw();},name==="Все"?"selected":"ghost")));
 search.oninput=draw;draw();
 const legacyItems=[...pItems("Переписка"),...pItems("Переписки")];
 const legacyBox=h("section",{className:"project-legacy-conversations"},h("h3",{},"Архивы ранее привязанных чатов"),h("p",{className:"project-form-hint"},"Это старые ссылки на обычные чаты приложения. Новые авторские переписки создаются внутри глав."));
 legacyItems.forEach(item=>{
  const source=chats().find(c=>c.id===item.chatId);
  legacyBox.append(h("article",{className:"project-conversation-card"},
   h("div",{className:"project-conversation-heading"},h("b",{},item.title),h("span",{className:"project-conversation-type"},({direct:"Личный чат",group:"Группа",channel:"Канал"}[item.chatType||source?.type]||"Архив"))),
   h("div",{className:"project-conversation-buttons"},item.chatId?btn("Открыть архив",()=>viewProjectConversation(item)):null,btn("Убрать из проекта",()=>pDelete(item),"ghost"))
  ));
 });
 page.replaceChildren(head,hero,top,h("div",{className:"project-section-actions"},search),filterBar,list,legacyItems.length?legacyBox:null);
}
async function viewProjectConversation(item){
 const chatId=item?.chatId;
 const source=chats().find(c=>c.id===chatId);
 if(!chatId||!source)return alert("Связанная переписка больше недоступна в этом аккаунте.");
 const wrap=h("div",{className:"project-chat-archive"});
 wrap.append(h("p",{className:"project-chat-archive-info"},"Архив связан с исходной перепиской. Сообщения здесь только для чтения; изменения в этом окне не создают копий."));
 modal("Архив · "+(item.title||chatName(source)),wrap);
 try{
  const snap=await getDocs(query(collection(db,"chats",chatId,"messages"),orderBy("createdAt","asc")));
  const docs=docsOf(snap);
  if(!docs.length){wrap.append(h("p",{},"В этой переписке пока нет сообщений."));return;}
  docs.forEach(message=>{
   const persona=message.persona&&chars[message.persona]?chars[message.persona].name:(users[message.uid]?.name||"Участник");
   const time=message.createdAt?.toDate?message.createdAt.toDate().toLocaleString("ru-RU"):"";
   const bubble=h("article",{className:"project-chat-archive-message"},h("div",{className:"project-chat-archive-meta"},h("b",{},persona),h("small",{},time)));
   if(message.text)bubble.append(h("p",{},message.text));
   if(message.kind==="photo"&&message.data?.startsWith("data:image/"))bubble.append(h("img",{src:message.data,alt:"Изображение сообщения"}));
   if(message.kind==="video"&&message.data?.startsWith("data:video/"))bubble.append(h("video",{src:message.data,controls:true}));
   if(message.kind==="file")bubble.append(h("small",{},message.fileName||"Файл"));
   if(message.kind==="poll")bubble.append(h("small",{},"Опрос: "+(message.pollQuestion||message.text||"")));
   wrap.append(bubble);
  });
 }catch(e){wrap.append(h("p",{},"Не удалось загрузить архив. Проверь доступ к исходной переписке."));fail(e);}
}
function openEventChainManager(events){
 const existing=[...new Set(events.map(event=>event.chainName).filter(Boolean))];
 const name=h("input",{placeholder:"Название цепочки событий",maxLength:100});
 const selected=h("div",{className:"project-event-chain-picker"});
 const choices=events.map(event=>{const check=h("input",{type:"checkbox",value:event.id,checked:!!event.chainName});return {event,check};});
 choices.forEach(({event,check})=>selected.append(h("label",{className:"project-event-chain-choice"},check,h("span",{},event.title),h("small",{},event.eventDate||"Без даты"))));
 const current=h("select",{},new Option("Новая цепочка",""),...existing.map(value=>new Option(value,value)));
 current.onchange=()=>{if(current.value)name.value=current.value;};
 modal("Управление цепочкой событий",h("p",{className:"project-form-hint"},"Отметь события, которые должны войти в последовательность. Можно создать новую цепочку или изменить существующую."),h("label",{},"Выбрать существующую цепочку",current),h("label",{},"Название цепочки",name),h("div",{className:"project-event-chain-picker-wrap"},selected),btn("Сохранить цепочку",run(async()=>{
  const title=name.value.trim();if(!title)return alert("Укажи название цепочки");
  const ids=choices.filter(x=>x.check.checked).map(x=>x.event.id);if(!ids.length)return alert("Выбери хотя бы одно событие");
  const batch=writeBatch(db);
  ids.forEach((id,index)=>batch.update(doc(db,"universeItems",id),{chainName:title,chainOrder:index+1,updatedAt:serverTimestamp()}));
  events.filter(event=>event.chainName===current.value&&!ids.includes(event.id)).forEach(event=>batch.update(doc(db,"universeItems",event.id),{chainName:"",chainOrder:1,updatedAt:serverTimestamp()}));
  await batch.commit();dlg.close();
 })));
}
function openProjectEventGenerator(){
 const modes=[
  ["Конфликт","Кто-то требует от героя невозможного. Что он готов потерять, если откажется?"],
  ["Открытие","Герой находит улику, которая противоречит всему, что он знал. Кто пытался её скрыть?"],
  ["Отношения","Два персонажа вынуждены провести время вместе после неприятного происшествия. Что меняется между ними?"],
  ["Тайна","В привычном месте обнаруживается деталь, которой раньше не было. Кто знает о ней больше остальных?"],
  ["Поворот","Союзник совершает поступок, который выглядит предательством. Какова настоящая причина?"],
  ["Последствие","Старое решение героя неожиданно возвращается. Кто теперь расплачивается за него?"],
  ["Передышка","После напряжённого периода персонажи получают редкий спокойный момент. Что нарушает его?"],
  ["Выбор","Герою предлагают два пути, и оба имеют цену. Какой выбор изменит дальнейший сюжет?"]
 ];
 const mode=h("select",{},...modes.map((m,i)=>new Option(m[0],String(i))));
 const seed=h("div",{className:"project-event-generator-prompt"});
 const title=h("input",{placeholder:"Название события",maxLength:90});
 const description=h("textarea",{rows:4,maxLength:3000,placeholder:"Разверни идею: участники, причина, конфликт и последствия…"});
 const reroll=()=>{const m=modes[Number(mode.value)]||modes[0];seed.replaceChildren(h("b",{},m[0]),h("p",{},m[1]));};
 mode.onchange=reroll;reroll();
 modal("Генератор сюжетных событий",h("p",{className:"project-form-hint"},"Генератор предлагает зацепку, а не пишет сюжет за тебя. Можно перегенерировать идею и изменить её перед сохранением."),h("label",{},"Тип события",mode),seed,btn("↻ Другая идея",()=>{mode.value=String((Number(mode.value)+1+Math.floor(Math.random()*(modes.length-1)))%modes.length);reroll();},"ghost"),h("label",{},"Название",title),h("label",{},"Твоя версия события",description),btn("Добавить в хронологию",run(async()=>{
  const prompt=modes[Number(mode.value)]||modes[0];if(!title.value.trim())title.value=prompt[0]+": новая зацепка";
  await addDoc(collection(db,"universeItems"),{owner:me.uid,universeId:selectedUniverseId,type:"work",category:"Событие",title:title.value.trim(),description:description.value.trim()||prompt[1],content:"",eventDate:"",chapterName:"",chainName:"",chainOrder:1,generatorType:prompt[0],createdAt:serverTimestamp(),updatedAt:serverTimestamp()});
  dlg.close();renderAuthorPage();
 })));
}
function editProjectToolItem(item,cat){
 const title=h("input",{value:item?.title||"",placeholder:cat==="Вдохновение"?"Название референса":cat==="Событие"?"Название события":cat==="Термин"?"Термин / имя":"Название предмета",maxLength:90});
 const description=h("textarea",{value:item?.description||"",placeholder:cat==="Вдохновение"?"Почему этот образ важен?":cat==="Событие"?"Что произошло?":cat==="Термин"?"Определение и значение":"Описание предмета",rows:4,maxLength:3000});
 const content=h("textarea",{value:cat==="Вдохновение"?"":item?.content||"",placeholder:cat==="Термин"?"Подробности, варианты написания…":cat==="Предмет"?"История, свойства, особенности…":"Дополнительные сведения…",rows:4,maxLength:12000});
 const date=h("input",{type:"date",value:item?.eventDate||""});
 const chainName=h("input",{value:item?.chainName||"",placeholder:"Например: Тайна исчезновения",maxLength:100});
 const chainOrder=h("input",{type:"number",min:1,max:999,value:item?.chainOrder||1});

 const owner=h("input",{value:item?.ownerName||"",placeholder:"Кто владеет предметом"});
 const chapter=h("select",{},new Option("Не привязывать к главе",""),...pItems("Глава").map(ch=>new Option(ch.title,ch.title)));
 chapter.value=item?.chapterName||"";
 const file=picker();file.accept="image/*";
 let image=item?.content?.startsWith("data:image/")?item.content:"";
 const preview=h("div",{className:"project-mood-preview"},image?h("img",{src:image,alt:""}):h("span",{},"Выбери изображение"));
 file.onchange=async()=>{if(!file.files[0])return;try{image=await compress(file.files[0],1000,44000);preview.replaceChildren(h("img",{src:image,alt:"Предпросмотр"}));}catch(e){fail(e);}};
 let fields=[h("label",{},"Название",title),h("label",{},"Описание",description)];
 if(cat==="Вдохновение")fields.push(h("label",{},"Изображение (до 44 КБ после сжатия)",file),preview);
 if(cat==="Событие")fields.push(h("label",{},"Дата события",date),h("label",{},"Связанная глава",chapter),h("label",{},"Цепочка событий (общее название)",chainName),h("label",{},"Порядок в цепочке",chainOrder),h("label",{},"Подробности",content));
 if(cat==="Термин")fields.push(h("label",{},"Расшифровка / подробности",content));
 if(cat==="Предмет")fields.push(h("label",{},"Владелец",owner),h("label",{},"Глава появления",chapter),h("label",{},"История и свойства",content));
 modal(item?"Изменить запись":"Добавить · "+({Вдохновение:"мудборд",Событие:"событие",Термин:"термин",Предмет:"предмет"}[cat]||cat),...fields,btn("Сохранить",run(async()=>{
  if(!title.value.trim())return alert("Добавь название");
  const data={owner:me.uid,universeId:selectedUniverseId,type:"work",category:cat,title:title.value.trim(),description:description.value.trim(),content:cat==="Вдохновение"?image:content.value.trim(),updatedAt:serverTimestamp()};
  if(cat==="Событие"){data.eventDate=date.value;data.chapterName=chapter.value;data.chainName=chainName.value.trim();data.chainOrder=Math.max(1,Number(chainOrder.value)||1);}
  if(cat==="Предмет"){data.ownerName=owner.value.trim();data.chapterName=chapter.value;}
  if(item)await updateDoc(doc(db,"universeItems",item.id),data);else await addDoc(collection(db,"universeItems"),{...data,createdAt:serverTimestamp()});
  dlg.close();
 })));
}
function editUniverse(universe=null,coverOnly=false){
  const title=h("input",{value:universe?.title||"",placeholder:"Название проекта",maxLength:70}),description=h("textarea",{value:universe?.description||"",placeholder:"Описание проекта...",rows:3,maxLength:1500}),status=h("select",{},new Option("В работе","В работе"),new Option("Идея","Идея"),new Option("Черновик","Черновик"));status.value=universe?.status||"В работе";
  let cover=universe?.cover||"";const file=picker();file.accept="image/*";const preview=h("div",{className:"project-cover-editor"},cover?h("img",{src:cover,alt:"Обложка проекта"}):h("span",{},"♧"));
  file.onchange=async()=>{if(!file.files[0])return;try{cover=await compress(file.files[0],900,220000);preview.replaceChildren(h("img",{src:cover,alt:"Обложка проекта"}));}catch(e){fail(e);}};
  const fields=coverOnly?[h("label",{},"Обложка проекта",file),preview]:[h("label",{},"Название",title),h("label",{},"Описание",description),h("label",{},"Статус проекта",status),h("label",{},"Обложка",file),preview];
  modal(coverOnly?"Изменить обложку":universe?"Настройки проекта":"Новый проект",...fields,btn(coverOnly?"Сохранить обложку":"Сохранить проект",run(async()=>{if(!universe&&!title.value.trim())return alert("Введи название проекта");const data=coverOnly?{cover,updatedAt:serverTimestamp()}:{owner:me.uid,title:title.value.trim(),description:description.value.trim(),status:status.value,cover,categories:universe?.categories||["Сюжет","Персонажи","Переписки","Локации","Заметки"],updatedAt:serverTimestamp()};if(universe)await updateDoc(doc(db,"universes",universe.id),data);else{const ref=await addDoc(collection(db,"universes"),{...data,createdAt:serverTimestamp(),itemCount:0});selectUniverse(ref.id);}dlg.close();})),universe&&!coverOnly?btn("Удалить проект",run(async()=>{if(!confirm("Удалить проект и все записи внутри него?"))return;const snap=await getDocs(query(collection(db,"universeItems"),where("universeId","==",universe.id),where("owner","==",me.uid)));for(const entry of snap.docs)await deleteDoc(entry.ref);await deleteDoc(doc(db,"universes",universe.id));selectUniverse(null);dlg.close();}),"ghost"):null);
}
function addUniverseCategory(universe) {
  const name=h("input",{placeholder:"Например: Локации, Лор, Главы",maxLength:35});
  modal("Новый раздел",h("label",{},"Название раздела",name),
    btn("Добавить",run(async()=>{const value=name.value.trim();if(!value)return alert("Введи название");const next=[...(universe.categories||["Персонажи","Переписки","Работы"])];if(next.includes(value))return alert("Такой раздел уже есть");await updateDoc(doc(db,"universes",universe.id),{categories:[...next,value],updatedAt:serverTimestamp()});selectedUniverseCategory=value;dlg.close();})));
}
function editUniverseItem(item=null, universe=universes.find(u=>u.id===selectedUniverseId)) {
  if(!universe)return;
  const type=h("select",{},new Option("Произведение / заметка","work"),new Option("Персонаж","character"),new Option("Переписка","chat"));
  type.value=item?.type||"work";
  const categories=[...new Set(["Сюжет","Персонажи","Переписки","Локации","Заметки",...(universe.categories||[])])];
  const category=h("select",{},...categories.map(c=>new Option(c,c)));
  category.value=item?.category||(selectedUniverseCategory!=="Все"?selectedUniverseCategory:(type.value==="character"?"Персонажи":type.value==="chat"?"Переписки":"Сюжет"));
  const title=h("input",{value:item?.title||"",placeholder:"Название",maxLength:90});
  const description=h("textarea",{value:item?.description||"",placeholder:"Краткое описание, заметки, роль персонажа…",rows:3,maxLength:3000});
  const content=h("textarea",{value:item?.content||"",placeholder:"Текст произведения или подробная информация…",rows:12,maxLength:50000});
  const character=h("select",{},new Option("Выбрать персонажа",""),...myChars().map(([id,c])=>new Option(c.name,id)));
  character.value=item?.characterId||"";
  character.onchange=()=>{if(character.value&&!title.value.trim())title.value=chars[character.value]?.name||"";};
  const chatSelect=h("select",{},new Option("Выбрать переписку",""),...chats().map(c=>new Option(chatName(c),c.id)));
  chatSelect.value=item?.chatId||"";
  chatSelect.onchange=()=>{if(chatSelect.value&&!title.value.trim())title.value=chatName(chats().find(c=>c.id===chatSelect.value)||{type:"group",name:"Переписка"});};
  const typeSpecific=h("div",{className:"author-type-fields"});
  function updateTypeFields(){typeSpecific.replaceChildren();if(type.value==="character"){typeSpecific.append(h("label",{},"Персонаж из твоего списка",character));if(!item&&selectedUniverseCategory==="Все"&&categories.includes("Персонажи"))category.value="Персонажи";}if(type.value==="chat"){typeSpecific.append(h("label",{},"Существующая переписка",chatSelect));if(!item&&selectedUniverseCategory==="Все"&&categories.includes("Переписки"))category.value="Переписки";}if(type.value==="work"){typeSpecific.append(h("label",{},"Текст работы",content));if(!item&&selectedUniverseCategory==="Все"&&categories.includes("Сюжет"))category.value="Сюжет";}}
  type.onchange=updateTypeFields;updateTypeFields();
  modal(item?"Редактировать запись":"Добавить в «"+universe.title+"»",
    h("label",{},"Тип записи",type),h("label",{},"Раздел",category),h("label",{},"Название",title),
    h("label",{},"Описание / заметки",description),typeSpecific,
    btn("Сохранить",run(async()=>{
      if(!title.value.trim())return alert("Добавь название");
      if(type.value==="character"&&!character.value)return alert("Выбери персонажа");
      if(type.value==="chat"&&!chatSelect.value)return alert("Выбери переписку");
      const data={owner:me.uid,universeId:universe.id,type:type.value,category:category.value,title:title.value.trim(),description:description.value.trim(),content:type.value==="work"?content.value:"",characterId:type.value==="character"?character.value:"",chatId:type.value==="chat"?chatSelect.value:"",updatedAt:serverTimestamp()};
      if(item)await updateDoc(doc(db,"universeItems",item.id),data);else await addDoc(collection(db,"universeItems"),{...data,createdAt:serverTimestamp()});
      dlg.close();
    }))
  );
}

// ---------- персонажи ----------
const CHAR_PROFILE_FIELDS = [
  ["age","Возраст"],["birthDate","Дата рождения"],["height","Рост"],["gender","Пол / гендер"],["pronouns","Местоимения"],
  ["species","Вид / раса"],["occupation","Род занятий / роль"],
  ["hairColor","Цвет волос"],["hairStyle","Причёска"],["eyeColor","Цвет глаз"],["skinTone","Тон кожи"],["bodyType","Телосложение"],["distinctiveFeatures","Особые приметы"],["clothingStyle","Стиль одежды"],["visualNotes","Общее визуальное впечатление"],
  ["appearance","Внешность (свободное описание)"],["personality","Характер"],
  ["biography","Краткая биография"],["backstory","История / прошлое"],
  ["relationships","Отношения и связи"],["abilities","Навыки и способности"],
  ["likes","Нравится"],["dislikes","Не нравится"],["quote","Любимая цитата / фраза"],
  ["socials","Социальные сети и ссылки"],["notes","Дополнительные заметки"]
];
function profileValue(c,key){return typeof c?.[key]==="string"?c[key]:"";}
function viewCharProfile(id) {
  const c=chars[id]; if(!c)return;
  const visualKeys=[["hairColor","Волосы"],["hairStyle","Причёска"],["eyeColor","Глаза"],["skinTone","Тон кожи"],["bodyType","Телосложение"],["distinctiveFeatures","Особые приметы"],["clothingStyle","Одежда"],["visualNotes","Общее визуальное впечатление"]];
  const colorKeys=["hairColor","eyeColor","skinTone"];
  const visualRows=visualKeys.filter(([key])=>profileValue(c,key).trim()).map(([key,label])=>{
    const value=profileValue(c,key),swatch=colorKeys.includes(key)&&/^#[0-9a-f]{6}$/i.test(value)?h("i",{className:"char-visual-swatch",style:"background-color:"+value}):null;
    return h("div",{className:"char-visual-fact"},h("b",{},label),h("span",{},swatch,value));
  });
  const rows=CHAR_PROFILE_FIELDS.filter(([key])=>!["age","birthDate","height"].includes(key)&&!visualKeys.some(([visualKey])=>visualKey===key)&&profileValue(c,key).trim()).map(([key,label])=>{
    let value=profileValue(c,key);
    if(key==="socials"){try{const data=JSON.parse(value);if(data&&typeof data==="object"){const owned=(data.channelIds||[]).map(id=>chats().find(ch=>ch.id===id)).filter(Boolean);value=["Юзернейм: "+(data.username||"не указан"),"Владеет каналами: "+(owned.length?owned.map(ch=>ch.name).join(", "):"нет"),data.other||""].filter(Boolean).join("\n");return h("section",{className:"char-profile-section"},h("b",{},label),h("p",{},value),owned.length?h("div",{className:"char-social-channel-links"},...owned.map(ch=>btn("Открыть · "+ch.name,()=>{dlg.close();openChat(ch.id);},"ghost"))):null);}}catch{}}
    return h("section",{className:"char-profile-section"},h("b",{},label),h("p",{},value));
  });
  modal("Анкета · "+c.name,
    h("div",{className:"char-profile-view"},
      c.avatar?h("img",{className:"char-profile-avatar",src:c.avatar,alt:c.name}):null,
      h("div",{className:"char-profile-heading"},h("h2",{},c.name),h("small",{},STATUS[c.status]||"персонаж"),h("div",{className:"char-profile-quick-facts"},...[["Возраст",profileValue(c,"age")],["Дата рождения",profileValue(c,"birthDate")],["Рост",profileValue(c,"height")]].filter(([,v])=>v).map(([label,value])=>h("span",{},h("b",{},label),value)))),
      h("section",{className:"char-visual-passport"},h("h3",{},"Визуальный паспорт"),visualRows.length?h("div",{className:"char-visual-grid"},...visualRows):h("p",{className:"char-profile-empty"},"Пока не заполнен. Добавь цвет волос, глаз и другие детали через редактирование анкеты.")),
      rows.length?rows:h("p",{className:"char-profile-empty"},"Дополнительные разделы анкеты пока пустые.")
    ),
    btn("✎ Редактировать анкету",()=>editChar(id)));
}
function editChar(id) {
  const c = chars[id] || { name: "", status: "online", avatar: "" };
  const name = h("input", { placeholder: "Имя персонажа", maxLength: 40, value: c.name });
  const status = h("select", {}, Object.entries(STATUS).map(([k, v]) => new Option(v, k)));
  status.value = c.status || "online";
  const file = picker();
  const palettes={
    hairColor:[["Чёрный","#211d1b"],["Тёмно-каштановый","#493126"],["Каштановый","#70452f"],["Рыжий","#b65b2a"],["Блонд","#d6bd78"],["Пепельный","#aaa69e"],["Белый","#e5e1d8"],["Розовый","#d88cae"],["Синий","#526fae"],["Фиолетовый","#8060a5"]],
    eyeColor:[["Карий","#65412d"],["Ореховый","#927044"],["Янтарный","#c18a32"],["Зелёный","#62845b"],["Голубой","#77a9d2"],["Синий","#426caa"],["Серый","#929da5"],["Фиолетовый","#8873b5"],["Красный","#a64e58"],["Чёрный","#29272b"]],
    skinTone:[["Очень светлый","#f3d9c7"],["Светлый","#e8c2a5"],["Средний","#c99270"],["Оливковый","#ad805e"],["Смуглый","#8a5d43"],["Тёмный","#593a30"]]
  };
  const fields=CHAR_PROFILE_FIELDS.map(([key,label])=>{
    const input=key==="birthDate"
      ? h("input",{className:"char-profile-input",type:"date",value:profileValue(c,key)})
      : key==="height" || ["hairColor","hairStyle","eyeColor","skinTone","bodyType","distinctiveFeatures","clothingStyle","visualNotes"].includes(key)
        ? h("input",{className:"char-profile-input",type:"text",maxLength:180,placeholder:({hairColor:"Например: тёмно-каштановые",hairStyle:"Например: длинные волнистые",eyeColor:"Например: серо-голубые",skinTone:"Например: светлая с тёплым подтоном",bodyType:"Например: худощавое, спортивное",distinctiveFeatures:"Шрамы, родинки, татуировки, особенности лица…",clothingStyle:"Например: винтаж, строгая классика, уличный стиль",visualNotes:"Силуэт, осанка, мимика, первое впечатление…"}[key]||label+"…"),value:profileValue(c,key)})
        : h("textarea",{className:"char-profile-input",rows:["appearance","personality","biography","backstory","relationships","socials"].includes(key)?4:2,maxLength:3000,placeholder:label+"…",value:profileValue(c,key)});
    let extra=null;
    if(palettes[key]){
      const picker=h("input",{type:"color",className:"char-color-picker",value:/^#[0-9a-f]{6}$/i.test(input.value)?input.value:palettes[key][0][1],title:"Выбрать произвольный оттенок"});
      picker.addEventListener("input",()=>{input.value=picker.value;});
      const swatches=h("div",{className:"char-color-swatches"},...palettes[key].map(([title,color])=>btn("",()=>{input.value=color;picker.value=color;}, "char-color-swatch-button")));
      [...swatches.children].forEach((button,index)=>{button.style.backgroundColor=palettes[key][index][1];button.title=palettes[key][index][0];button.setAttribute("aria-label",palettes[key][index][0]);});
      extra=h("div",{className:"char-color-control"},picker,swatches,h("small",{},"Выбери оттенок или впиши название цвета в поле выше."));
    }
    return {key,label,input,extra};
  });
  const template=h("select",{},new Option("Выбрать шаблон анкеты…",""),new Option("Главный герой","hero"),new Option("Антагонист","antagonist"),new Option("Загадочный персонаж","mystery"),new Option("Второстепенный персонаж","support"),new Option("Фэнтези-персонаж","fantasy"),new Option("Обычный человек","realistic"));
  const applyTemplate=btn("Применить шаблон",()=>{
    const presets={
      hero:{personality:"Цель персонажа:\\nГлавная мотивация:\\nСильные стороны:\\nСлабости и страхи:\\nВнутренний конфликт:",biography:"Кто он в начале истории?\\nЧего хочет добиться?\\nЧто изменит его жизнь?\\nКем станет к финалу?",backstory:"Детство и семья:\\nВажные события прошлого:\\nГлавная травма или секрет:\\nЧто сформировало его характер?"},
      antagonist:{personality:"Главная цель:\\nПочему считает себя правым?\\nМетоды и принципы:\\nСлабое место:\\nЧто может вызвать сочувствие?",biography:"Публичный образ:\\nИстинные намерения:\\nОтношение к герою:\\nВозможность искупления:",backstory:"Прошлое и происхождение:\\nСобытие, изменившее его:\\nПричина конфликта:\\nСекрет:"},
      mystery:{personality:"Что показывает окружающим:\\nЧто скрывает:\\nПротиворечия:\\nСтранные привычки:\\nЧто его выдаёт?",biography:"Что известно другим:\\nЧто известно читателю:\\nЧто пока скрыто:\\nКогда раскрывается тайна:",backstory:"Происхождение:\\nИсчезнувшие годы:\\nГлавная загадка прошлого:"},
      support:{personality:"Роль в жизни главного героя:\\nЧерты характера:\\nСильные стороны:\\nСлабости:",biography:"Первое появление:\\nОтношения с основными героями:\\nВклад в сюжет:\\nЛичная цель:",backstory:"Ключевые события прошлого:\\nСемья и окружение:\\nЛичный секрет:"},
      fantasy:{species:"Раса / народ:\\nОсобенности вида:",occupation:"Роль в мире:\\nФракция / гильдия:",abilities:"Магия или способности:\\nОграничения и цена использования:\\nСнаряжение:",backstory:"Родина и культура:\\nПроисхождение:\\nСвязь с историей мира:\\nЛегенда или пророчество:"},
      realistic:{occupation:"Профессия / учёба:\\nПовседневные обязанности:",personality:"Привычки:\\nСильные стороны:\\nНедостатки:\\nСтрахи и желания:",biography:"Семья и окружение:\\nРабота / учёба:\\nГлавная цель сейчас:\\nПроблема, с которой столкнулся:",backstory:"Детство:\\nВажные решения:\\nОпыт, который повлиял на характер:"}
    };
    const data=presets[template.value];if(!data)return;
    fields.forEach(({key,input})=>{if(data[key]&&!input.value.trim())input.value=data[key];});
  },"ghost");
  const profileForm=h("div",{className:"char-profile-form"},
    h("h4",{},"Основное"),h("label",{},"Имя",name),h("label",{},"Статус",status),h("label",{},"Аватар",file),
    h("h4",{},"Шаблон анкеты"),h("p",{className:"project-form-hint"},"Шаблон добавит вопросы-подсказки только в пустые поля. Заполненные данные останутся без изменений."),h("div",{className:"char-template-row"},template,applyTemplate),
    h("h4",{},"Внешность · подбор оттенков"),h("p",{className:"project-form-hint"},"Для волос, глаз и кожи можно выбрать готовый оттенок или открыть палитру и настроить свой цвет."),h("h4",{},"Анкета"),...fields.map(({label,input,extra})=>h("label",{},label,input,extra))
  );
  modal(id ? "Редактирование персонажа" : "Новый персонаж", profileForm,
    btn("Сохранить анкету", run(async () => {
      if (!name.value.trim()) return alert("Введите имя");
      const data = { owner: me.uid, name: name.value.trim(), status: status.value, avatar: await avatarFrom(file) || c.avatar || "" };
      fields.forEach(({key,input})=>data[key]=input.value.trim());
      if (id) {
        await setDoc(doc(db, "chars", id), data, {merge:true});
        const linkedItems=universeItems.filter(item=>item.characterId===id);
        await Promise.all(linkedItems.map(item=>updateDoc(doc(db,"universeItems",item.id),{title:data.name,updatedAt:serverTimestamp()})));
      } else await addDoc(collection(db, "chars"), data);
      dlg.close();
    })),
    id && btn("Удалить персонажа", run(async () => {
      if(!confirm("Удалить персонажа «"+c.name+"» из вашего мессенджера?\\n\\nЕго профиль исчезнет из списка персонажей. Старые сообщения останутся в чатах, но будут отображаться как сообщения удалённого персонажа."))return;
      // В мессенджере удаляем только принадлежащий пользователю документ chars.
      // Не обновляем документы чатов и сообщения: участник не имеет права менять
      // состав персонажей в чужих чатах, и такие побочные записи вызывали permission-denied.
      await deleteDoc(doc(db,"chars",id));
      dlg.close();
      if(activePersonaId===id)setActivePersona("");
      render();
      renderMessages();
    }), "ghost"));
}
$("newChar").onclick = () => editChar();

// Полностью удаляет документы переписки и комментарии перед удалением группы/канала.
async function permanentlyDeleteChat(c) {
  if (!c || !["group", "channel"].includes(c.type) || c.creator !== me.uid) {
    throw new Error("Удалять группу или канал может только создатель");
  }
  let batch = writeBatch(db), pending = 0;
  const flush = async () => {
    if (!pending) return;
    await batch.commit();
    batch = writeBatch(db);
    pending = 0;
  };
  const removeRef = async ref => {
    batch.delete(ref);
    pending++;
    if (pending >= 400) await flush();
  };
  const msgSnap = await getDocs(collection(db, "chats", c.id, "messages"));
  for (const message of msgSnap.docs) {
    const comments = await getDocs(collection(db, "chats", c.id, "messages", message.id, "comments"));
    for (const comment of comments.docs) await removeRef(comment.ref);
    await removeRef(message.ref);
  }
  await removeRef(doc(db, "chats", c.id));
  await flush();
}

// ---------- группы и каналы ----------
const check = (value, text, checked) => h("label", {}, h("input", { type: "checkbox", value, checked }), text);
const checked = box => [...box.querySelectorAll("input:checked")].map(i => i.value);
const peopleList = (selected = []) => h("div", {}, Object.entries(users).filter(([id]) => id !== me.uid).map(([id, u]) => check(id, u.name, selected.includes(id))));
const charList = (selected = []) => h("div", {}, Object.entries(chars).map(([id, c]) => check(id, "🎭 " + c.name, selected.includes(id))));

function newChat(type, projectId = null) {
  const name = h("input", { placeholder: "Название", maxLength: 40 });
  const description = h("textarea", { placeholder: "Описание (необязательно)", maxLength: 500, rows: 3 });
  const people = peopleList();
  const projectCast = projectId
    ? pItems("Персонаж").map(item=>item.characterId).filter((id,index,all)=>id&&all.indexOf(id)===index&&chars[id]).map(id=>[id,chars[id]])
    : Object.entries(chars);
  const cast = h("div",{},projectCast.map(([id,c])=>check(id,"🎭 "+c.name,false)));
  modal(type === "group" ? "Новая группа" : "Новый канал", name, description, h("b", {}, "Люди"), people, h("b", {}, "Персонажи"), cast,
    btn("Создать", run(async () => {
      if (!name.value.trim()) return alert("Введите название");
      const data = { type, name: name.value.trim(), description: description.value.trim(), creator: me.uid, avatar: "", members: [me.uid, ...checked(people)], chars: checked(cast), admins: [me.uid], pinned: [], updatedAt: serverTimestamp() };
      dlg.close();
      const created = await addDoc(collection(db, "chats"), data);
      if(projectId){
        await addDoc(collection(db,"universeItems"),{
          owner:me.uid,universeId:projectId,type:"work",category:"Переписка",
          title:data.name,description:data.description||"",content:"",
          chatId:created.id,chatType:type,chapterIds:[],
          createdAt:serverTimestamp(),updatedAt:serverTimestamp()
        });
      }
      openChat(created.id);
    })));
}
$("newGroup").onclick = () => newChat("group");
$("newChannel").onclick = () => newChat("channel");

function openChatInfo() {
  const c = chat(), ref = doc(db, "chats", c.id);
  if (c.type === "direct") return modal(chatName(c), h("p", {}, $("subtitle").textContent));
  const leave = c.creator === me.uid
    ? h("p", { className: "muted" }, "Вы создатель. Вы можете удалить группу или канал для всех участников.")
    : btn("Выйти", run(async () => {
        const members = c.members.filter(x => x !== me.uid);
        const admins = adminsOf(c).filter(x => x !== me.uid);
        if (!confirm("Выйти из чата?")) return;
        dlg.close();
        unsubscribe();
        await updateDoc(ref, { members, admins });
      }), "ghost");
  const deleteCommunity = c.creator === me.uid
    ? btn(c.type === "channel" ? "🗑 Удалить канал для всех" : "🗑 Удалить группу для всех", run(async () => {
        const label = c.type === "channel" ? "канал" : "группу";
        if (!confirm(`Безвозвратно удалить ${label} «${c.name}» вместе со всеми сообщениями и комментариями для всех участников?`)) return;
        dlg.close();
        if (current === c.id) {
          unsubscribe();
          closeChat();
        }
        await permanentlyDeleteChat(c);
      }), "ghost danger")
    : null;

  if (!isAdmin(c)) return modal(c.name,
    c.description && h("p", {}, c.description),
    h("b", {}, "Участники"),
    c.members.map(id => h("div", {}, (users[id]?.name || "…") + (adminsOf(c).includes(id) ? " (админ)" : ""))),
    charsOf(c).map(id => h("div", {}, "🎭 " + (chars[id]?.name || "…"))),
    leave);

  const name = h("input", { value: c.name, maxLength: 40 });
  const description = h("textarea", { value: c.description || "", placeholder: "Описание", maxLength: 500, rows: 3 });
  const file = picker();
  const reactionLimit = h("select", {}, [0,1,2,3,4,5,6].map(n => new Option(n === 0 ? "Не показывать" : String(n), String(n))));
  reactionLimit.value = String(c.reactionLimit ?? 6);
  const showViews = h("input", { type: "checkbox", checked: c.showViews !== false });
  const people = peopleList(c.members), cast = charList(charsOf(c));
  const canManageRoles = c.creator === me.uid;
  const adminIds = adminsOf(c);
  const admins = h("div", {}, c.members.filter(id => id !== c.creator).map(id =>
    canManageRoles
      ? check(id, users[id]?.name || "…", adminIds.includes(id))
      : h("div", {}, (users[id]?.name || "…") + (adminIds.includes(id) ? " · администратор" : ""))));
  modal("Управление", avatar(c.avatar, c.name), name, description, h("label", {}, "Аватарка", file),
    ...(c.type === "channel" ? [h("b", {}, "Вид публикаций"), h("label", {}, "Количество отображаемых реакций", reactionLimit), h("label", {}, showViews, "Показывать количество просмотров")] : []),
    h("b", {}, "Участники"), people, h("b", {}, "Персонажи"), cast,
    h("b", {}, canManageRoles ? "Назначение администраторов" : "Администраторы"),
    admins,
    btn("Сохранить", run(async () => {
      const members = [...new Set([
        me.uid, ...checked(people),
        ...(!canManageRoles ? [c.creator, ...adminIds] : [])
      ])];
      const data = {
        name: name.value.trim() || c.name, description: description.value.trim(), avatar: await avatarFrom(file) || c.avatar || "",
        members, chars: checked(cast),
      };
      if (c.type === "channel") {
        data.reactionLimit = Number(reactionLimit.value);
        data.showViews = showViews.checked;
      }
      if (canManageRoles) data.admins = [...new Set([c.creator, ...checked(admins).filter(x => members.includes(x))])];
      else data.admins = adminIds.filter(x => members.includes(x));
      dlg.close();
      await updateDoc(ref, data);
    })),
    leave, deleteCommunity);
}

$("infoBtn").onclick = openChatPersonaPicker;

// Верхнее меню чата: медиаархив и палитра.
$("moreBtn").onclick = e => {
  e.stopPropagation();
  $("moreMenu").hidden = !$("moreMenu").hidden;
};
$("mediaMenuItem").onclick = () => { $("moreMenu").hidden = true; $("mediaBtn").click(); };
$("lookMenuItem").onclick = () => { $("moreMenu").hidden = true; $("chatLookBtn").click(); };
document.addEventListener("click", e => {
  if (!e.target.closest("#moreWrap")) $("moreMenu").hidden = true;
});

// ---------- медиаархив ----------
$("mediaBtn").onclick = run(async () => {
  if (current && historyLoadedFor !== current) await loadEntireHistory(current);
  const of = kind => messages.filter(m => kindOf(m) === kind).reverse();
  const links = messages.flatMap(m => (m.text || "").match(/https?:\/\/\S+/g) || []);
  const row = m => h("div", { className: "row" }, h("span", {}, content(m)), btn("→", () => { dlg.close(); jump(m.id); }, "ghost"));
  modal("Медиаархив",
    h("b", {}, "Фото"), h("div", { className: "grid" }, of("photo").map(m => h("img", { src: isImage(dataOf(m)) ? dataOf(m) : "", onclick: () => { dlg.close(); jump(m.id); } }))),
    h("b", {}, "Видео"), of("video").map(row),
    h("b", {}, "Файлы"), of("file").map(row),
    h("b", {}, "Голосовые"), of("voice").map(row),
    h("b", {}, "Ссылки"), links.map(url => h("div", {}, h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, url))));
});

// ---------- оформление (хранится на этом устройстве) ----------
let chatLooks = {};
try { chatLooks = JSON.parse(localStorage.getItem("characterMessenger.chatLooks.v1")) || {}; } catch {}
function applyChatLook(c = chat()) {
  const root = document.documentElement;
  const theme = c ? (chatLooks[c.id] || {}) : {};
  for (const [key, css] of [["chatbg", "--chatbg"], ["mine", "--mine"], ["size", "--size"]]) {
    if (theme[key]) root.style.setProperty(css, key === "size" ? theme[key] + "px" : theme[key]);
    else if (look[key]) root.style.setProperty(css, key === "size" ? look[key] + "px" : look[key]);
    else root.style.removeProperty(css);
  }
}
function saveChatLook(id, key, value) {
  chatLooks[id] = { ...(chatLooks[id] || {}), [key]: value };
  try { localStorage.setItem("characterMessenger.chatLooks.v1", JSON.stringify(chatLooks)); } catch {}
  applyChatLook(chat());
}
$("chatLookBtn").onclick = () => {
  const c = chat();
  if (!c) return;
  const theme = chatLooks[c.id] || {};
  const color = (key, fallback) => h("input", { type: "color", value: theme[key] || fallback,
    oninput: e => saveChatLook(c.id, key, e.target.value) });
  const size = h("input", { type: "range", min: 12, max: 22, value: theme.size || look.size || 15,
    oninput: e => saveChatLook(c.id, "size", e.target.value) });
  modal("Оформление чата · " + chatName(c),
    h("p", {}, "Настройки сохраняются отдельно для этого чата и не меняют оформление остальных переписок."),
    h("label", {}, "Фон переписки", color("chatbg", look.chatbg || "#F4F6F8")),
    h("label", {}, "Мои сообщения", color("mine", look.mine || "#D5F0DC")),
    h("label", {}, "Размер текста", size),
    btn("Сбросить оформление этого чата", () => {
      delete chatLooks[c.id];
      try { localStorage.setItem("characterMessenger.chatLooks.v1", JSON.stringify(chatLooks)); } catch {}
      applyChatLook(chat());
      dlg.close();
    }, "ghost"));
};

// ---------- общее оформление (хранится на этом устройстве) ----------
let look = {};
try { look = JSON.parse(localStorage.getItem("look")) || {}; } catch {}
function applyLook() {
  const root = document.documentElement;
  root.classList.toggle("dark", !!look.dark);
  for (const [key, css] of [["chatbg", "--chatbg"], ["mine", "--mine"], ["size", "--size"]]) {
    if (look[key]) root.style.setProperty(css, key === "size" ? look[key] + "px" : look[key]);
    else root.style.removeProperty(css);
  }
  try { localStorage.setItem("look", JSON.stringify(look)); } catch {}
}
applyLook();
$("look").onclick = () => {
  const set = (key, value) => { look[key] = value; applyLook(); };
  const color = (key, fallback) => h("input", { type: "color", value: look[key] || fallback, oninput: e => set(key, e.target.value) });
  modal("Оформление",
    h("label", {}, h("input", { type: "checkbox", checked: !!look.dark, onchange: e => set("dark", e.target.checked) }), "Тёмная тема"),
    h("label", {}, "Фон чата", color("chatbg", look.dark ? "#17212b" : "#f4f6f8")),
    h("label", {}, "Мои сообщения", color("mine", look.dark ? "#2f5440" : "#d5f0dc")),
    h("label", {}, "Размер шрифта", h("input", { type: "range", min: 12, max: 22, value: look.size || 15, oninput: e => set("size", e.target.value) })),
    btn("Сбросить", () => { look = {}; applyLook(); dlg.close(); }, "ghost"));
};
