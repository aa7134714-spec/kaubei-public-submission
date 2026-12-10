// 裝置 ID：前端產生隨機 UUID，存在 localStorage + Cookie，投稿時一起送出。
// 這不是 IG 帳號、不是真實身分，只用來算「1 裝置每天 3 篇」。
// 換瀏覽器 / 清除網站資料會產生新的裝置 ID，額度會重新計算。
function getDeviceId() {
  let id = null;
  try { id = localStorage.getItem('kaubei_device_id'); } catch (_) {}
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!id || !uuidRe.test(id)) {
    if (window.crypto && crypto.randomUUID) {
      id = crypto.randomUUID();
    } else {
      // 舊瀏覽器 fallback：用 Math.random 拼 UUID v4 格式
      id = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });
    }
    try { localStorage.setItem('kaubei_device_id', id); } catch (_) {}
  }
  try {
    document.cookie = 'kaubei_device_id=' + encodeURIComponent(id) +
      '; max-age=31536000; path=/; SameSite=Lax';
  } catch (_) {}
  return id;
}
