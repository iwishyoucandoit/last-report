const firebaseConfig = {
  apiKey: "AIzaSyD1RdLuohEc4tDBa2SsQwh0T4URZE0tLnw",
  authDomain: "farelog-f8af3.firebaseapp.com",
  projectId: "farelog-f8af3",
  storageBucket: "farelog-f8af3.firebasestorage.app",
  messagingSenderId: "646474948498",
  appId: "1:646474948498:web:ebc5fa11fb262e7e032b4b",
};

const firebaseSdkVersion = "13.5.1";
let auth;
let db;
let authSdk;
let firestoreSdk;
let initError;

export async function initializeFirebase(onUserChanged) {
  try {
    const sdkBase = `https://www.gstatic.com/firebasejs/${firebaseSdkVersion}`;
    const [appSdk, loadedAuthSdk, loadedFirestoreSdk] = await Promise.all([
      import(`${sdkBase}/firebase-app.js`),
      import(`${sdkBase}/firebase-auth.js`),
      import(`${sdkBase}/firebase-firestore.js`),
    ]);
    const app = appSdk.getApps().length
      ? appSdk.getApp()
      : appSdk.initializeApp(firebaseConfig);
    authSdk = loadedAuthSdk;
    firestoreSdk = loadedFirestoreSdk;
    auth = authSdk.getAuth(app);
    db = firestoreSdk.getFirestore(app);
    authSdk.onAuthStateChanged(auth, onUserChanged, (error) => {
      initError = error;
      console.error("Firebase authentication state failed.", error);
    });
  } catch (error) {
    initError = error;
    throw error;
  }
}

export async function signInWithGoogle() {
  ensureReady();
  const provider = new authSdk.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const result = await authSdk.signInWithPopup(auth, provider);
  return result.user;
}

export async function signOutUser() {
  ensureReady();
  await authSdk.signOut(auth);
}

export async function saveCloudSearch(uid, payload) {
  ensureReady();
  const item = { ...payload, createdAt: new Date().toISOString() };
  const reference = await firestoreSdk.addDoc(
    firestoreSdk.collection(db, "users", uid, "savedSearches"),
    item,
  );
  return { id: reference.id, ...item };
}

export async function listCloudSearches(uid) {
  ensureReady();
  const savedSearches = firestoreSdk.collection(db, "users", uid, "savedSearches");
  const query = firestoreSdk.query(savedSearches, firestoreSdk.orderBy("createdAt", "desc"));
  const snapshot = await firestoreSdk.getDocs(query);
  return snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
}

export async function deleteCloudSearch(uid, id) {
  ensureReady();
  await firestoreSdk.deleteDoc(firestoreSdk.doc(db, "users", uid, "savedSearches", id));
}

export function friendlyFirebaseError(error) {
  const code = error?.code || "";
  if (code === "auth/operation-not-allowed") return "Firebase 尚未啟用 Google 登入，請在 Authentication 的登入方式中啟用 Google。";
  if (code === "auth/unauthorized-domain") return "Firebase 尚未授權目前網站網域，請在 Authentication 的設定中加入 GitHub Pages 網域。";
  if (code === "auth/popup-blocked") return "瀏覽器封鎖了登入視窗，請允許此網站開啟彈出視窗後重試。";
  if (code === "auth/popup-closed-by-user") return "登入視窗已關閉，尚未完成登入。";
  if (code === "auth/cancelled-popup-request") return "登入已取消，請再試一次。";
  if (code === "permission-denied" || code === "firestore/permission-denied") return "無法存取雲端搜尋清單，請確認 Firestore 規則已部署。";
  if (initError && !auth) return "Firebase 載入失敗，請確認網路連線後重新整理。";
  return error?.message || "Firebase 服務暫時無法使用，請稍後重試。";
}

function ensureReady() {
  if (!auth || !db || !authSdk || !firestoreSdk) {
    throw initError || new Error("Firebase 尚未初始化。");
  }
}
