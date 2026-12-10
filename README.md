# 靠北KauBei 匿名投稿公開站

Instagram 帳號：@www539833（靠北KauBei）

這是給大眾使用的公開投稿站，任何人打開連結就能直接投稿。
**不用 IG 登入、不用 Meta 開發者 App、沒有 OAuth、不用打帳號密碼。**

## 流程總覽

1. 訪客打開公開連結，首頁看到已公開投稿，點「我要投稿」。
2. 投稿頁會在瀏覽器產生一個隨機裝置 ID（UUID，存在 localStorage + Cookie），投稿時一起送出。這個 ID 不是 IG 帳號、不是真實身分，只用來算「1 裝置每天 3 篇」。
3. 寫內容、送出 → 狀態 `pending`（待審核），不會立即公開。投稿頁會顯示今天還可以投幾篇。
4. 管理員在 `/admin.html` 輸入 ADMIN_TOKEN 登入審核。
5. 通過 → 依投稿順序拿到公開編號 #1、#2、#3…，公開清單只顯示編號 + 內容，不顯示投稿人。
6. 拒絕 → 不公開、也不佔編號。

## 目錄結構

```
kaubei-public-submission/
├── package.json          # Node 依賴：express、express-session、dotenv（資料庫用 Node 22.5+ 內建 node:sqlite）
├── server.js             # 後端：投稿、裝置+IP 限流、審核、封鎖
├── .env.example          # 環境變數範本（複製成 .env 後填值）
├── .gitignore
├── README.md             # 本文件
└── public/
    ├── index.html        # 首頁：已公開投稿清單
    ├── submit.html       # 投稿頁：免登入，顯示今日剩餘篇數、我的投稿
    ├── admin.html        # 管理員審核頁：Token 登入
    ├── device.js         # 裝置 ID 產生與儲存（localStorage + Cookie）
    └── style.css
```

---

## 一、設定（不需要 Meta 開發者 App）

本版完全不需要到 developers.facebook.com 申請 App，也沒有 App ID / Secret / OAuth 回呼網址要設定。

只需要設定兩個環境變數：

```bash
cp .env.example .env
```

在 `.env` 填入：

```
ADMIN_TOKEN=請換成隨機長字串_例如用密碼產生器產生32字以上
SESSION_SECRET=請換成隨機長字串_至少32字元
IP_HASH_SALT=請換成隨機長字串_只用來雜湊IP
PORT=3000
DATABASE_PATH=./data.db
```

說明：

- **ADMIN_TOKEN**：管理員登入用的 Token，在 `/admin.html` 輸入。請用隨機長字串，不要用生日、帳號或簡單密碼。Token 只存在伺服器環境變數與管理員腦中，不要貼在 IG 貼文或群組。
- **SESSION_SECRET**：用來簽署管理員登入 Session，正式環境務必換掉。
- **IP_HASH_SALT**：用來雜湊 IP 的鹽值。若不設定，會用 SESSION_SECRET 衍生，仍可運作，但建議另外設定。
- 若還沒設定 ADMIN_TOKEN，管理員頁會顯示「尚未設定完成」，無法登入審核；一般投稿功能不受影響。

---

## 二、本機執行

```bash
cd kaubei-public-submission
npm install
cp .env.example .env
# 填好 .env（至少 ADMIN_TOKEN 和 SESSION_SECRET）
npm start
```

打開 http://localhost:3000

- 首頁可以看到公開投稿（剛開始是空的）。
- 投稿頁不用登入，直接寫內容送出。
- 管理員頁輸入 ADMIN_TOKEN 登入後可以看到待審核。

---

## 三、部署

### 推薦：Render（最適合這個專案）

本專案用 SQLite 檔案 + Express Session，需要一台長期跑著的 Node 伺服器 + 可寫入的磁碟，Render Web Service 最適合。

1. 把這個資料夾推上 GitHub（確認 `.env` 和 `data.db` 沒有被推上去，`.gitignore` 已設定）。
2. 到 https://render.com 建立 **Web Service**，選你的 repo，設定：
   - Build Command：`npm install`
   - Start Command：`npm start`
   - Environment：`Node`
3. 在 Render 的 **Environment Variables** 填入 `ADMIN_TOKEN`、`SESSION_SECRET`、`IP_HASH_SALT`（`PORT` 由 Render 自動給，不用自己設；`DATABASE_PATH` 若有用持久化磁碟再改）。
4. 在 Render 加一塊 **Persistent Disk**（例如掛載到 `/var/data`），並把 `DATABASE_PATH` 設成 `/var/data/data.db`，否則每次重新部署資料庫會被清空。
5. 部署完成後，用自己的裝置測試投稿 → 管理員審核 → 公開完整流程。

### 其他選擇

- **VPS / Railway / Fly.io / 自架主機：** 同樣適用，只要能長期跑 `node server.js`、有可寫入磁碟、能設環境變數即可。
- **Vercel / Cloudflare Pages（不推薦直接部署本專案）：** 這類 Serverless 平台不適合長期跑 Express + SQLite 檔案資料庫。若堅持要用，需改成 Postgres / Turso 等外部資料庫 + 改寫 Session 儲存，超出本專案範圍。

部署後檢查清單：

- [ ] `https://你的網域/api/health` 回傳 `{"ok":true,...}`
- [ ] 投稿頁顯示「今天還可以投幾篇」，送出後變成待審核
- [ ] 同一裝置投滿 3 篇後，顯示「今天已經投稿 3 篇了，明天再來」
- [ ] 用 ADMIN_TOKEN 登入 `/admin.html`，能看到待審核
- [ ] 公開清單看不到任何投稿人身分資訊

---

## 四、管理員審核方式

- 管理員頁面：`https://你的網域/admin.html`
- 輸入 ADMIN_TOKEN 登入，登入狀態存在 Session（7 天）。登出請按頁面上的「登出」。
- 待審核佇列依投稿時間由舊到新排列，建議依序審核，這樣公開編號就會等於投稿順序。
- 每篇待審核會顯示：裝置雜湊前 8 碼、IP 雜湊前 8 碼、投稿時間、內容。**原始 IP 不會被記錄，也看不到。**
- 按「通過公開」→ 系統在資料庫交易內取目前最大編號 +1，指定給這篇，狀態變 `approved`，公開清單立即出現。
- 按「拒絕」→ 狀態變 `rejected`，`public_seq` 保持 NULL，不佔編號、不會公開。
- 按「封鎖此裝置」/「封鎖此 IP」→ 把該雜湊加入封鎖名單，之後用同一裝置 / IP 就不能投稿了。封鎖 IP 時請小心：學校、宿舍、手機網路可能很多人共用同一個 IP。
- 「已封鎖」清單可以按「解除封鎖」恢復。
- 管理員投稿不受每日上限限制：同一瀏覽器先用 ADMIN_TOKEN 登入，再用投稿頁投稿時，後端會跳過裝置 / IP 每日上限檢查（封鎖檢查仍會擋）。

---

## 五、資料模型與每日上限邏輯

### 資料表

**submissions** — 投稿

| 欄位 | 說明 |
| --- | --- |
| id | 流水號（投稿順序） |
| device_hash | 裝置 ID 的 SHA-256 雜湊（管理員只看到前 8 碼） |
| ip_hash | IP 的 SHA-256(IP + IP_HASH_SALT) 雜湊（管理員只看到前 8 碼，原始 IP 不存） |
| content | 投稿文字（最多 2000 字） |
| status | `pending` / `approved` / `rejected` |
| public_seq | 公開編號，只有 `approved` 才有；`rejected` 永遠 NULL |
| taipei_date | 投稿當天的台北日期（YYYY-MM-DD），用來算每日上限 |
| created_at | 投稿時間（ISO） |
| reviewed_at | 審核時間（ISO） |

**blocked** — 封鎖名單

| 欄位 | 說明 |
| --- | --- |
| hash | 被封鎖的裝置或 IP 雜湊（主鍵） |
| kind | `device` 或 `ip` |
| created_at | 封鎖時間（ISO） |

不存原始 IP、不存 IG 帳號、不存密碼、不存 access token。裝置 ID 是前端產生的隨機 UUID，只用來限流。

### 每日上限

- 以 **Asia/Taipei** 的日期計算，不是 UTC。程式用 `Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' })` 取得當天日期，存進 `taipei_date`。
- **裝置上限（主要）：** 同一裝置 ID（雜湊後比對）當天投稿數達到 3 篇就擋下，回傳 429 與「今天已經投稿 3 篇了，明天再來」。前端投稿頁會先查 `/api/quota` 顯示剩餘篇數。
- **IP 上限（次要防洗版）：** 同一 IP（雜湊後比對）當天投稿數達到 10 篇就擋下，回傳 429 與「今天這個 IP 已經投稿 10 篇了，明天再來」。上限設 10 而不是 3，是為了避免學校 / 宿舍 / 手機 CGNAT 共用 IP 時，一個人投滿就害整棟 / 整個電信區段的人都不能投。
- 計數時 pending + approved + rejected 都算，避免用被拒絕來洗篇數。
- 裝置 ID 存在 localStorage + Cookie，換瀏覽器、換手機、清除網站資料會產生新的裝置 ID，額度會重新計算——這是免登入設計的取捨，IP 上限就是第二道防線。
- 管理員（已用 ADMIN_TOKEN 登入的 Session）不受每日上限限制，但被封鎖的裝置 / IP 仍會被擋。
- 公開編號：通過時取 `MAX(public_seq) + 1`，在交易內完成，避免兩篇同時通過拿到同一編號。被拒絕的不佔編號，所以編號不會跳號。

### API 一覽

| 方法與路徑 | 說明 | 權限 |
| --- | --- | --- |
| GET /api/config | 每日上限、是否已設定 ADMIN_TOKEN | 公開 |
| GET /api/health | 健康檢查 | 公開 |
| GET /api/quota?deviceId=… | 今日裝置 / IP 已投、剩餘篇數 | 公開 |
| GET /api/public | 已通過清單（只有編號 + 內容） | 公開 |
| POST /api/submit | 投稿，進待審核 | 公開（需帶 deviceId） |
| GET /api/me/submissions?deviceId=… | 同一裝置的投稿紀錄 | 公開（需帶 deviceId） |
| POST /api/admin/login | 管理員 Token 登入 | 需 ADMIN_TOKEN |
| POST /api/admin/logout | 管理員登出 | 管理員 |
| GET /api/admin/me | 是否為管理員、是否已設定 Token | 公開 |
| GET /api/admin/queue | 待審核 + 最近已處理 + 已封鎖 | 僅管理員 |
| POST /api/admin/approve/:id | 通過，發公開編號 | 僅管理員 |
| POST /api/admin/reject/:id | 拒絕，不佔編號 | 僅管理員 |
| POST /api/admin/block | 封鎖裝置 / IP 雜湊 | 僅管理員 |
| POST /api/admin/unblock | 解除封鎖 | 僅管理員 |

---

## 尚未完成、需要站長做的事

1. 設定 `ADMIN_TOKEN`、`SESSION_SECRET`、`IP_HASH_SALT`（見第一節），不要用簡單密碼。
2. 部署到 Render 或 VPS，設定環境變數與持久化磁碟。
3. 用自己的裝置測試完整流程：投稿 3 篇 → 第 4 篇被擋 → 管理員審核通過 → 公開編號 #1、#2、#3 依序出現。
4. 測試封鎖功能：封鎖測試裝置後，該裝置不能再投稿，解除後恢復。
