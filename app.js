import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut }
  from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { getFirestore, collection, doc, setDoc, addDoc, updateDoc, onSnapshot, query, where, orderBy, limitToLast, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const $ = id => document.getElementById(id);

let me, users = {}, chats = [], current = null, subs = [], stopMessages, heartbeat;

const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text; // textContent защищает от вставки чужого HTML
  if (cls) node.className = cls;
  return node;
};
const fail = e => { console.error(e); alert("Ошибка: " + (e.code || e.message)); };

// ---------- вход ----------
$("auth").onsubmit = async e => {
  e.preventDefault();
  $("authError").textContent = "";
  const email = $("email").value.trim(), pass = $("password").value;
  const name = $("name").value.trim();
  try {
    if (e.submitter?.value === "register") {
      if (!name) throw new Error("Введите имя");
      const { user } = await createUserWithEmailAndPassword(auth, email, pass);
      await setDoc(doc(db, "users", user.uid), { name, lastSeen: serverTimestamp() });
    } else {
      await signInWithEmailAndPassword(auth, email, pass);
    }
  } catch (err) { $("authError").textContent = err.code || err.message; }
};

$("logout").onclick = async () => {
  await ping(false).catch(() => {});
  await signOut(auth);
  location.reload();
};

onAuthStateChanged(auth, user => {
  me = user;
  $("auth").hidden = !!user;
  $("app").hidden = !user;
  subs.forEach(stop => stop());
  subs = [];
  clearInterval(heartbeat);
  users = {};
  if (!user) return;

  subs.push(onSnapshot(collection(db, "users"), snap => {
    const hadProfile = !!users[me.uid];
    users = {};
    snap.forEach(d => users[d.id] = d.data());
    // профиль мог не сохраниться при регистрации
    if (!users[me.uid] && !snap.metadata.fromCache) {
      setTimeout(() => {
        if (!users[me.uid]) setDoc(doc(db, "users", me.uid), { name: me.email.split("@")[0], lastSeen: serverTimestamp() }).catch(fail);
      }, 3000);
    }
    if (!hadProfile) ping(true).catch(console.error); // сразу отмечаемся «в сети»
    render();
  }, fail));

  subs.push(onSnapshot(query(collection(db, "chats"), where("members", "array-contains", user.uid)), snap => {
    chats = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    render();
  }, fail));

  heartbeat = setInterval(() => { ping(true).catch(console.error); render(); }, 30000);
});

// ---------- онлайн ----------
function ping(online) {
  if (!me || !users[me.uid]) return Promise.resolve();
  return updateDoc(doc(db, "users", me.uid), { lastSeen: online ? serverTimestamp() : null });
}
document.addEventListener("visibilitychange", () => ping(!document.hidden).catch(console.error));

const isOnline = uid => {
  const t = users[uid]?.lastSeen?.toMillis?.();
  return !!t && Date.now() - t < 70000;
};

// ---------- списки ----------
const otherId = chat => chat.members.find(id => id !== me.uid);
const chatTitle = chat => chat.type === "group" ? "👥 " + chat.name : users[otherId(chat)]?.name || "…";

function render() {
  if (!me) return;
  $("me").textContent = users[me.uid]?.name || "";

  $("chats").replaceChildren(...[...chats]
    .sort((a, b) => (b.updatedAt?.seconds ?? 1e12) - (a.updatedAt?.seconds ?? 1e12))
    .map(chat => {
      const li = el("li", chatTitle(chat));
      if (chat.id === current) li.className = "active";
      else if (chat.type === "direct" && isOnline(otherId(chat))) li.className = "online";
      li.onclick = () => openChat(chat.id);
      return li;
    }));

  $("users").replaceChildren(...Object.keys(users).filter(id => id !== me.uid).map(id => {
    const li = el("li", users[id].name, isOnline(id) ? "online" : "");
    li.onclick = () => openDirect(id).catch(fail);
    return li;
  }));

  const chat = chats.find(c => c.id === current);
  if (!chat) return;
  $("title").textContent = chatTitle(chat);
  $("subtitle").textContent = chat.type === "group"
    ? `участников: ${chat.members.length}, онлайн: ${chat.members.filter(isOnline).length}`
    : isOnline(otherId(chat)) ? "в сети" : "не в сети";
}

// ---------- чаты ----------
async function openDirect(uid) {
  const members = [me.uid, uid].sort();
  const id = members.join("_");
  if (!chats.some(c => c.id === id)) {
    await setDoc(doc(db, "chats", id), { type: "direct", name: "", members, updatedAt: serverTimestamp() });
  }
  openChat(id);
}

$("newGroup").onclick = () => {
  $("groupName").value = "";
  $("groupUsers").replaceChildren(...Object.keys(users).filter(id => id !== me.uid).map(id => {
    const label = el("label"), box = el("input");
    box.type = "checkbox";
    box.value = id;
    label.append(box, users[id].name);
    return label;
  }));
  $("groupDialog").returnValue = "";
  $("groupDialog").showModal();
};

$("groupDialog").onclose = async () => {
  if ($("groupDialog").returnValue !== "create") return;
  const name = $("groupName").value.trim();
  const picked = [...$("groupUsers").querySelectorAll("input:checked")].map(i => i.value);
  if (!name || !picked.length) return alert("Нужно название и хотя бы один участник");
  try {
    const ref = await addDoc(collection(db, "chats"), { type: "group", name, members: [me.uid, ...picked], updatedAt: serverTimestamp() });
    openChat(ref.id);
  } catch (e) { fail(e); }
};

function openChat(id) {
  current = id;
  $("app").classList.add("open");
  $("send").hidden = false;
  $("messages").replaceChildren();
  stopMessages?.();
  const q = query(collection(db, "chats", id, "messages"), orderBy("createdAt"), limitToLast(50));
  stopMessages = onSnapshot(q, snap => {
    $("messages").replaceChildren(...snap.docs.map(d => bubble(d.data({ serverTimestamps: "estimate" }))));
    scrollDown();
  }, fail);
  render();
}

const scrollDown = () => $("messages").scrollTop = $("messages").scrollHeight;
$("back").onclick = () => $("app").classList.remove("open");

function bubble(m) {
  const div = el("div", "", m.uid === me.uid ? "msg mine" : "msg");
  if (m.uid !== me.uid) div.append(el("strong", users[m.uid]?.name || "…"));
  if (m.photo?.startsWith("data:image/jpeg;base64,")) {
    const img = el("img");
    img.onload = scrollDown;
    img.src = m.photo;
    div.append(img);
  }
  if (m.text) div.append(el("span", m.text));
  div.append(el("small", m.createdAt?.toDate().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })));
  return div;
}

// ---------- отправка ----------
async function sendMessage(chatId, data) {
  await addDoc(collection(db, "chats", chatId, "messages"), { uid: me.uid, text: "", photo: "", ...data, createdAt: serverTimestamp() });
  await updateDoc(doc(db, "chats", chatId), { updatedAt: serverTimestamp() });
}

$("send").onsubmit = e => {
  e.preventDefault();
  const text = $("text").value.trim();
  if (!text || !current) return;
  $("text").value = "";
  sendMessage(current, { text }).catch(fail);
};

// Фото уменьшается и хранится прямо в Firestore (лимит документа 1 МБ),
// поэтому платный Firebase Storage не нужен.
async function compress(file) {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  for (let side = 1280; side >= 320; side = Math.round(side * 0.75)) {
    const k = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * k));
    canvas.height = Math.max(1, Math.round(bitmap.height * k));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/jpeg", 0.75);
    if (url.length < 700000) return url;
  }
  throw new Error("Фото слишком большое");
}

$("photo").onchange = async e => {
  const file = e.target.files[0], chatId = current;
  e.target.value = "";
  if (!file || !chatId) return;
  try { await sendMessage(chatId, { photo: await compress(file) }); }
  catch (err) { fail(err); }
};
