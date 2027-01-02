# 部署、備份與還原

第一次部署照順序做第 1 到 4 節。之後更新只需要執行 `pnpm release`，或依第 9 節設定自動部署。

## 1. 需要申請的服務

| 服務                                                                       | 用途                           | 費用                                                                               |
| -------------------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------- |
| [Cloudflare 帳號](https://dash.cloudflare.com/sign-up)                     | 以下所有服務                   | 免費                                                                               |
| [Workers](https://developers.cloudflare.com/workers/platform/pricing/)     | 執行程式與 D1 資料庫           | 付費方案，每月 5 美元起，還原期限 30 天。免費方案只適合試用：產生頁面時可能超過 CPU 上限，經常超過時讀者會看到錯誤頁。[Workers Cache](https://developers.cloudflare.com/workers/cache/) 減少了產生的次數，但會讓每次開啟頁面計為數次請求，平常不計次的靜態檔案也可能計入每天 10 萬次的額度 |
| [R2](https://developers.cloudflare.com/r2/pricing/)                        | 存放作品檔案，需在後台啟用一次 | 每月 10 GB 內免費                                                                  |
| [Queues](https://developers.cloudflare.com/queues/platform/pricing/) 與 [Browser Run](https://developers.cloudflare.com/browser-run/pricing/) | 拍攝清單的縮圖                 | 包含在 Workers 付費方案：每月 100 萬次操作、10 小時瀏覽器時間，約可拍 3,600 張。超過後每小時 0.09 美元。免費方案每天 10 分鐘，約 100 張，[每 10 秒只能拍一張](https://developers.cloudflare.com/browser-run/limits/) |
| [Google Cloud 專案](https://console.cloud.google.com/)                       | 管理介面的登入                 | 免費                                                                               |
| 一個網域，DNS 由 Cloudflare 管理                                           | 網站與作品各用一個子網域       | 依網域而定                                                                         |

網站與作品要使用**兩個不同的主機名稱**，目前設定為：

| 主機名稱                   | 用途                                            | 誰會打開                                       |
| -------------------------- | ----------------------------------------------- | ---------------------------------------------- |
| `ks.ericts.com`            | 正式網站：管理介面、CLI API、共同連結、公開清單 | 管理介面只有作者，共同連結與公開清單開放給讀者 |
| `ksusercontent.ericts.com` | 作者做的 HTML：固定版、嵌入、作者預覽           | 通常由網頁在背景載入，讀者很少直接看到         |

兩者可以是同一網域的子網域，因為作品在瀏覽器沙箱中執行，讀不到其他網站的資料。日後若開放其他人發布，建議把作品移到另外註冊的網域，多一層隔離。

`ericts.com` 的 DNS 必須由 Cloudflare 管理，而且這兩個主機名稱不能已有 DNS 紀錄。部署時會自動新增，不影響網域上原有的網站。

兩個名稱都會留在外部：共同連結使用 `ks`，固定版與嵌入使用 `ksusercontent`。分享作品後若要更換，舊名稱必須繼續轉址到新名稱，已分享的連結才會有效。目前沒有內建這項轉址。

D1、R2 與 Queues 由下一節的指令建立，不必另外申請。

## 2. 建立資料庫與儲存空間

需要 Node.js 22.19 以上與 pnpm。

```sh
pnpm install
cd apps/api
pnpm wrangler login
pnpm wrangler d1 create keepstuff --location apac
pnpm wrangler r2 bucket create keepstuff --location apac
pnpm wrangler queues create keepstuff-thumbnails
```

若 Wrangler 詢問是否自動加入設定檔，請選否。R2 bucket 維持預設的非公開狀態，不要設定公開網域。

**從還沒有縮圖圖片的版本更新時**，也要先執行最後一行，否則 `pnpm release` 會停在 API Worker：資料庫與內容 Worker 已經更新，API 與網站仍是舊版。這不影響使用，建立後重新部署即可。原有作品的縮圖由每小時的排程補上，每次最多 100 件，每 15 秒一件。

## 3. 設定登入

管理介面用 Google 登入，由 KeepStuff 自己處理。一般 Google 帳號即可，不需要 Workspace。先在 Google 取得用戶端：

1. 在 [Google Cloud Console](https://console.cloud.google.com/auth/clients) 建立專案並設定同意畫面，目標對象選「外部」。
2. 在「用戶端」新增一個「網頁應用程式」。已授權的重新導向 URI 填 `https://ks.ericts.com/api/auth/callback/google`，已授權的 JavaScript 來源留空。
3. 記下用戶端 ID 與密鑰。密鑰只顯示一次，遺失時要新增一組。

第 4 節會把它們存進 Cloudflare。部署後開啟 `https://ks.ericts.com/sign-in`，按 Continue with Google。Google 顯示沒有存取權時，在同意畫面的「目標對象」把自己加入測試使用者。

不必另外加權限：KeepStuff 只用 Google 登入[預設的](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid) `openid`、`email` 與 `profile`。

除非你依第 10 節開放試用，否則只有 `OWNER_EMAIL` 能登入，其他人的資料不會留下。登入維持 30 天，資料庫只存姓名、Email、頭像網址與 Google 帳號代號，不存 IP 或 Google 的權杖。姓名與頭像每次登入時更新，這項功能之前就登入的人，下次登入後才有。

**要換成另一個 Email 時**，再執行一次 `pnpm run secrets`。原本的帳號立刻失去權限。這也會更換預覽金鑰，開啟中的預覽會失效，作品不受影響。

**要讓所有瀏覽器立刻登出**，或懷疑密鑰外洩時，再執行一次 `pnpm run google`。它會更換簽章金鑰，原本的登入全部失效。如果外洩的是 Google 用戶端密鑰，要先在 Google Cloud 新增一組並停用舊的，再貼上新的。

**改用或加上 Cloudflare Access（選用）**

KeepStuff 也接受 [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/) 的登入，適合想用 Google 以外的方式登入的人。Access 擋在網站前面，所以兩種都設定時，要先通過 Access 才到得了 KeepStuff 的登入頁。Zero Trust 有免費方案，但設定時要填付款資料。

1. 在 Zero Trust 新增一個 self-hosted 應用程式，網址填 `ks.ericts.com`，路徑留空。`ksusercontent.ericts.com` 不需要設定。
2. 政策選擇 Allow，條件為 Emails，只填 `OWNER_EMAIL` 的 Email。
3. 加上五個[公開路徑](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/#make-specific-paths-public)，表中的 `/*` 不可省略。少加一個，讀者或 CLI 會遇到登入頁：

   | 路徑            | 用途                     |
   | --------------- | ------------------------ |
   | `/api/v1/*`     | CLI，用自己的 token 驗證 |
   | `/a/*`          | 共同連結                 |
   | `/explore/*`    | 公開清單                 |
   | `/privacy`      | 隱私權說明，沒有 `/*`    |
   | `/_keepstuff/*` | 公開頁面的樣式與程式     |

   想讓陌生人也看到首頁時，再加上 `/`，**後面不可加 `*`**，否則整個網站都不再經過 Access。加上後用無痕視窗確認：首頁打得開，`/library` 仍要求登入。公開後 Access 不再檢查首頁的身分，所以你自己開啟首頁時可能不會自動轉到後台，按 Sign in 即可。

4. 把團隊網域 `https://<team>.cloudflareaccess.com` 與應用程式的 AUD tag，填入 `apps/api/wrangler.jsonc` 的 `ACCESS_TEAM_DOMAIN` 與 `ACCESS_AUD`，再部署。

**要拿掉 Access 時**，先用 Google 登入，按右上角的頭像看到 Sign out 才刪除應用程式，否則會把自己鎖在外面。頭像與 Sign out 只在用 Google 登入時顯示。刪除後把上面兩個值清空，再部署。

## 4. 填入設定並部署

編輯 `apps/content`、`apps/api` 與 `apps/web` 的 `wrangler.jsonc` 裡的 `env.production`。**目前填的是 `ks.ericts.com` 的正式設定，部署自己的網站時，下表每一項都要換成自己的值：**

| 欄位                               | 內容                                              |
| ---------------------------------- | ------------------------------------------------- |
| `database_id`                      | 建立 D1 時顯示的 ID，`content` 與 `api` 相同      |
| `routes[].pattern`                 | 各自的主機名稱，不含 `https://`。`api` 的兩項保留後面的路徑 |
| `routes[].zone_name`               | 主機名稱所屬的網域，例如 `ericts.com`             |
| `CONTENT_ORIGIN`、`SITE_ORIGIN`    | 各自的完整網址，含 `https://`，結尾無斜線         |
| `ACCESS_TEAM_DOMAIN`、`ACCESS_AUD` | 使用 Cloudflare Access 時才填，見第 3 節          |

這些值都不是密碼，可以提交到 Git。Email、Google 的用戶端與簽章金鑰則以 secret 保存：

```sh
pnpm run secrets    # 第一次部署或更換 Email 時執行，會詢問登入用的 Email
pnpm run google     # 第一次部署時執行，貼上第 3 節的用戶端 ID 與密鑰
pnpm release        # 更新資料庫並部署三個 Worker
```

仍有範例值沒改時，三個指令都會停下並列出位置。沿用了 `ks.ericts.com` 的設定則不會被發現，請自行核對。

**從兩個 Worker 的版本升級時**，`ks` 的主機名稱要從 `keepstuff-manage` 移到新的 `keepstuff-web`。先關閉網站再換，讀者看到的是維護中，而不是作品已撤回：

1. 暫停第 9 節的自動部署。
2. `pnpm release --maintenance`，**在升級前的版本執行**，看到 `Closed.` 再繼續。
3. 換到新版本，執行 `pnpm install` 與 `pnpm --filter @keepstuff/web release`。Wrangler 會說明主機名稱屬於另一個 Worker，並詢問是否移過去，請選是。
4. `pnpm release --without-rebuild`，部署其他部分並開放。這裡沒有還原資料，所以不需要重建。
5. 依下面的清單檢查，再恢復自動部署。之後的更新不需要這些步驟。

第 3 步完成後，到第 4 步部署 API 之前，管理介面會是 404，因為舊的 API 還不會回答新網站。第 4 步依「內容、API、網站」的順序部署並開放，所以中途失敗時，網站可能已經部分開放：內容部署完，讀者就看得到作品；API 部署完，也能寫入。排除原因後重新執行第 4 步即可。要退回舊版時，在升級前的版本執行 `pnpm release --without-rebuild`，並同意把主機名稱移回 `keepstuff-manage`。

**只有網站部署失敗時**，在排除原因後執行以下指令。它只建置並部署網站，不動資料庫，也不改變維護模式。`pnpm release` 在這時可能會停下，因為它從網站判斷目前是否開放：

```sh
pnpm --filter @keepstuff/web release
```

**部署後檢查：**

- [ ] 用無痕視窗開啟 `https://ks.ericts.com` 會看到首頁，從 Sign in 登入後到 `/library`，看得到作品清單。之後再開啟首頁會直接轉到 `/library`，按右上角的頭像登出後又看到首頁
- [ ] 還沒登入時，`https://ks.ericts.com/settings` 會先要求登入
- [ ] 用無痕視窗開啟 `https://ks.ericts.com/explore/`，不需登入，樣式正常
- [ ] `https://ks.ericts.com/api/v1/items` 回傳 JSON 的 `UNAUTHORIZED`，而不是登入頁
- [ ] 在後台的 **Workers & Pages → keepstuff-manage → Settings → Domains & Routes** 看得到 `/api/*` 與 `/admin/api/*` 兩條 Routes。少了它們，請求會改由網站轉送，平常看不出差別，但網站故障時 CLI 也會跟著不能用
- [ ] 發布、分享一件測試作品，用沒有登入的手機開啟共同連結，再把它嵌入部落格
- [ ] 刪掉網址中 `?sk=` 之後的部分，手機看不到作品
- [ ] 停止分享後，手機重新整理得到 404。再次分享會得到不同的連結

## 5. 安裝 CLI 與 Agent Skill

需要 Node.js 22.19 以上。

```sh
npm install --global keepstuff
keepstuff login --url https://ks.ericts.com
```

**用 [Vite+](https://viteplus.dev) 管理 Node.js 時，把本節的 `npm install --global` 都換成 `vp install --global`。** 用 npm 安裝不會報錯，但指令不會出現在 PATH。`pnpm cli:install` 會自動選擇，不必更換。

token 在管理介面的 Settings 建立，並存入 macOS 鑰匙圈。其他系統存成只有自己能讀的檔案。CI 改用環境變數 `KEEPSTUFF_URL` 與 `KEEPSTUFF_TOKEN`。

安裝教 Agent 使用 CLI 的 Skill。它編譯在 CLI 裡，所以內容一定符合目前的 CLI 版本：

```sh
keepstuff skill install                             # 電腦上的 Claude Code 與 Codex，所有專案都能用
keepstuff skill install --dir ~/.cursor/skills      # 其他 Agent 的 skills 資料夾
keepstuff skill default                             # 不說 KeepStuff 時，Agent 要不要也用它
keepstuff skill uninstall                           # 移除 Skill 與加進去的說明
```

更新時先部署網站，再執行：

```sh
npm install --global keepstuff@latest && keepstuff skill install
```

要使用還沒發布的修改，在 repo 執行 `pnpm install && pnpm cli:install`。它會取代已安裝的版本，再次安裝 `keepstuff@latest` 就會換回來。見[發布 CLI](releasing.md)。

- 有 `~/.claude` 就裝到 `~/.claude/skills`，有 `~/.codex` 就裝到 `~/.agents/skills`。後者也有其他 Agent 會讀。
- 用 `--dir` 裝過的資料夾記在 `~/.config/keepstuff/skills.json`，之後不帶 `--dir` 執行也會一起更新。不想再更新就刪除裡面的 `keepstuff` 資料夾。
- 第一次安裝後會問要不要把 KeepStuff 設為預設。只有 Skill 時，使用者沒說「KeepStuff」，Agent 常改用自己內建的 artifact 或 Sites。同意後，CLI 在 `~/.claude/CLAUDE.md` 與 `~/.codex/AGENTS.md` 加上一段說明，所有專案都有效。沒有同意就不會更改，回答過也不會再問。
- 要改變決定就執行 `keepstuff skill default`，或加上 `--use always`、`--use sharing`（只用於要給別人看的內容）或 `--use never`（移除）。CI、沒有終端機的程式，以及 CLI 認得的 Agent（例如 Claude Code 與 Codex）執行 `skill install` 時不會被問，也不會更改這些檔案。
- 要從電腦移除 KeepStuff，先執行 `keepstuff skill uninstall`，再執行 `npm uninstall --global keepstuff`。npm 移除套件時不會執行 CLI，順序相反就會留下 Skill 與說明，只能自己刪除 `keepstuff` 資料夾，以及 `<!-- keepstuff:start -->` 到 `<!-- keepstuff:end -->` 的文字。作品與登入設定都會保留，自己建立的連結也是。不能詢問時要加上 `--yes`。
- 任何一處的 Skill 過期時，CLI 會在 stderr 提醒。
- 安裝的 Skill 由 CLI 管理，更新時直接取代。要修改就改 `skills/keepstuff`，不要改安裝後的檔案。
- 開發 Skill 時可以把 `skills/keepstuff` 連結到 skills 資料夾，修改立即生效。CLI 不會改動連結。

## 6. 每日備份

```sh
keepstuff export --out ~/Backups/keepstuff
```

第一次下載全部內容，之後只下載新的版本，並補回缺少或大小不符的檔案。加上 `--verify` 會重新讀取並核對每個檔案，建議每半年演練時執行一次。只需要具有 Read 權限的 token。管理介面會顯示上次備份時間，超過兩天會警告。

備份要放在 Cloudflare 以外的地方。最簡單的做法是存到會自動同步的資料夾，例如 iCloud 雲碟，再用 `cron` 每天執行。電腦關機時不會備份，因此常態離線的電腦要改用一台持續開機的主機或排程服務。

有作品無法備份時，其他作品仍會完成，指令以 `BACKUP_INCOMPLETE` 結束並列出原因。這次不算完成的備份，管理介面的時間不會更新。

伺服器還原後可能重複使用版本號，草稿也可能變回較舊的。匯出遇到不同的內容時，會把原來的副本改名為 `<版本>.replaced-<時間>`、`draft.replaced-<時間>` 或 `tags.json.replaced-<時間>`，並列在 `replaced`。匯入會略過這些副本。`sharing.json` 僅供查閱，匯入時不會套用。`tags.json` 是最新版發布後才改的標籤，匯入時會套用，沒有它的舊備份則採用該版的標籤。維護期間無法匯出。備份中的刪除紀錄只增不減，即使伺服器還原後忘了某次刪除也會保留。

備份是一般檔案，沒有 KeepStuff 也能直接打開 `items/<ID>/versions/<版本>/site/index.html`。

## 7. 還原

先判斷遺失了什麼：

| 情況                        | 做法                      |
| --------------------------- | ------------------------- |
| 資料被改錯，D1 與 R2 都還在 | A．還原 D1 後重播紀錄     |
| D1 遺失，R2 還在            | A．建立新的 D1 後重播紀錄 |
| R2 或整個帳號遺失           | B．重新部署後匯入異地備份 |
| 管理介面顯示有檔案遺失      | C．匯入異地備份補回檔案   |

管理介面的 Settings → Admin 顯示 recovery records are waiting 時，先等它完成再還原，否則已停止分享或刪除的作品可能重新出現。

**A．還原資料庫**

1. `pnpm release --maintenance`，讀者會看到 503，所有寫入停止。部署後，舊版本還會繼續回應約半分鐘，所以指令會等到 API 與內容 Worker 連續一分鐘都確定關閉才結束。**看到 `Closed.` 之前不要還原**，否則已停止分享的作品可能短暫公開。維護期間自動部署會拒絕執行，不會讓網站提早開放。D1 已遺失時這個指令會失敗，先做第 2 步。**看到之後，再等 15 分鐘才還原。** 每小時與每日的清理最多執行 15 分鐘，關閉網站後不會再開始新的。不等的話，還原點若剛好在清理途中，清理會以為自己仍可繼續。有 `member` 時（第 10 節），趁這時在 `apps/api` 記下名單：

   ```sh
   pnpm wrangler d1 execute DB --env production --remote --command \
     "SELECT u.email, g.role FROM guests g JOIN \"user\" u ON u.id = g.user_id"
   ```

2. 在 `apps/api` 執行 `pnpm wrangler d1 time-travel restore DB --env production --timestamp=<時間>`。Cloudflare 會選擇指定時間之前的還原點，可能早好幾分鐘。這段差距裡已發布的版本、分享與刪除會由第 4 步補回，草稿則會遺失。若 D1 已遺失，改為建立新的 D1 並更新 `database_id`。
3. **再執行一次 `pnpm release --maintenance`**，補上還原時間點之後的資料表變更。少了這一步，Settings → Admin 可能無法顯示系統狀態。

   有 `member` 時，再列一次名單，和還原前的比較：

   - 該留下卻變回 `trial` 的人，再改成 `member`。**沒改就按 Start rebuild，會永久刪除他的作品與檔案。**
   - 還原前已經刪除、現在又出現的人，再刪除一次。

4. 開啟管理介面的 Settings → Admin，按 Start rebuild。它會依序套用 token 撤銷、刪除、版本、標籤與分享紀錄，再檢查檔案。
5. 顯示 no files are missing 後，依「重新開放前的檢查」確認，再執行 `pnpm release`。用 Google 登入時，在 `pnpm release` 之前先執行 `pnpm run google`，因為還原會讓已登出的瀏覽器恢復登入。缺少檔案時先做 C。草稿不在備份紀錄內，重建不會提示缺少。D1 曾經遺失時，也要在開放前依 C 匯入異地備份，否則草稿的檔案之後會被清理。

網站關閉後若沒有重建過，`pnpm release` 會拒絕重新開放，因為已停止分享的作品可能重新公開。確定沒有還原任何資料時，才用 `pnpm release --without-rebuild` 略過。

**不要在開放狀態下直接還原 D1。** 這會繞過上面的檢查：已停止分享的作品會立刻重新公開，已撤銷的 token 也可能恢復使用，最多一小時後管理介面才會警告。已經這樣做時，立刻執行第 1 步，不要先發布或分享，然後從第 3 步繼續。這段期間發布到作品的內容，重建後可能依還原點之後的分享紀錄變成公開，開放前要逐一檢查。

**重新開放前的檢查**

維護期間讀者看到 503，管理介面的網頁預覽也一樣，但清單與 CLI 仍可讀取：

1. 在作品清單確認每件作品的可見範圍，特別是最近停止分享的作品。不確定就改為 Private。
2. 挑幾件作品，包括最近更新的一件，用 CLI 取回最新版並在本機開啟。下載時會核對每個檔案的雜湊值。D1 曾經遺失時，要先在管理介面建立新的 token：

   ```sh
   keepstuff get <ID> --out check/<ID>
   keepstuff preview check/<ID>
   ```

3. 確認頁面上方沒有 The database is older than the recovery records 或 files are missing 的警告。

**重建停在無法讀取的紀錄時**，畫面會顯示 `Journal record journal/… is not readable`。略過它可能讓已撤回的內容重新出現，所以要由你決定。在 `apps/api` 執行：

1. 取回並保留一份：`pnpm wrangler r2 object get keepstuff/<紀錄> --remote --file damaged.json`。內容只是格式有誤時，修正後用 `r2 object put` 寫回，再重建一次。
2. 無法修正時，依類別處理，再重建一次：

   - `journal/deletions/`：**不要刪除**，否則已刪除的作品可能重新出現。檔名就是作品 ID，用以下內容寫回。`deletedAt` 填現在的時間，因為內容會在 30 天後清除：

     ```json
     {
       "schemaVersion": 1,
       "type": "deletion",
       "itemId": "<ID>",
       "latestVersion": 0,
       "deletedAt": "<時間，例如 2026-12-29T00:00:00.000Z>",
       "deletedBy": "restore"
     }
     ```

   - `journal/versions/`：用 `pnpm wrangler r2 object delete keepstuff/<紀錄> --remote` 刪除。少掉的那一版可從異地備份匯入。
   - `journal/tags/`：用相同指令刪除。D1 還記得最後的修改時，每日清理會發現少了紀錄，之後的整點排程再重新寫入，否則標籤變回最新版發布時的樣子。
   - `journal/sharing/`：用相同指令刪除。可見範圍會以前一筆紀錄為準，**可能比你最後的決定更公開**。重建完成後、重新開放前，先到管理介面檢查這件作品，不確定就改為 Private。維護期間可以停止分享，但不能分享。

**重建列出版本衝突時**，代表還原後、重建前，同一個版本號已用於新內容。資料庫中的新內容會保留，舊內容從衝突的版本起都不加入，只剩備份紀錄與檔案。這件作品的可見範圍只會縮小，不會因舊紀錄而開放給更多人。在 `apps/api` 執行，`<版本>` 補零到 8 位，例如 `00000002`：

1. 取回舊紀錄：`pnpm wrangler r2 object get keepstuff/journal/versions/<ID>/<版本>.json --remote --file old.json`。
2. 要留下舊內容時，依 `files` 的 `r2Key` 用相同指令逐一取回檔案，再以 `keepstuff publish` 發布成新版本。
3. 刪除舊紀錄：`pnpm wrangler r2 object delete keepstuff/journal/versions/<ID>/<版本>.json --remote`。列出的每個版本都要處理。下一次整點排程會寫入目前的版本，並解除衝突，之後的分享與清理都恢復正常。

**刪除後無法復原**，舊內容的檔案之後會被清理。不確定時先保留 `old.json`。

衝突解除之前不要分享這件作品。如果 D1 在這之前又完全遺失，重建會加回舊內容，並套用這次的分享決定。

**B．匯入異地備份**

**匯入的作品一律變成 Private。** 每件作品在上傳版本或草稿的檔案前就會停止分享，即使後來發生衝突或中斷也一樣。匯入整份備份會影響其中所有還原的作品。單獨執行 A 的資料庫重建仍會依 R2 紀錄還原分享設定。

1. 依第 2 到 4 節重新建立服務，最後改用 `pnpm release --maintenance`。
2. 在管理介面建立一個 token，勾選 Read、Save drafts 與 Import a backup，並執行 `keepstuff login --url https://<管理網址>`。
3. 執行 `keepstuff import ~/Backups/keepstuff`。同一個網站一次只執行一個匯入，期間不要重建或更改分享。若回報 `RESTORE_INCOMPLETE`，依 `failed` 的原因修正後重新執行到完成。用 `--json` 可取得已確認停止分享的 ID 清單 `unshared`。**匯入失敗的作品也可能已停止分享**，例如停止分享後才發現本機缺檔，這件作品就會同時列在 `failed` 和 `unshared`。若整個程序被中止，先前處理過的作品也可能已停止分享，請重新執行匯入到完成。
4. 在 Settings → Admin 按 Start rebuild，確認 no files are missing。
5. 依「重新開放前的檢查」確認，撤銷這個 token，再執行 `pnpm release`。

發布時間會保留。重新開放後，先預覽再決定是否分享。選 Link only 會產生新的金鑰，請更新連結及嵌入。選 Public 會使用原本以作品 ID 組成的公開網址。API token 不在備份內，需重新建立。

**C．補回遺失的檔案**

1. `pnpm release --maintenance`。
2. 依 B 的第 2、3 步匯入。**即使只需補回一個檔案，匯入整份備份仍會停止分享所有匯入的作品。** CLI 只上傳遺失的檔案，保留網站已有的版本和草稿。版本號相同但內容不同或草稿衝突時，會列在 `conflicts`。有版本衝突時，該作品後續的版本也略過。
3. 在 Settings → Admin 按 Start rebuild，確認 no files are missing，撤銷 token，再執行 `pnpm release`。

管理介面會列出受影響的作品。遺失的檔案只屬於草稿時，直接用 `keepstuff save` 重新保存那份草稿即可，不需要進入維護模式。

建議每半年用另一個測試帳號演練一次 B。

## 8. 觀察與排錯

- API Worker 的紀錄在 Cloudflare 後台的 Workers Logs。每次寫入都有一筆 `write`，包含操作、作品與 token 名稱。三個 Worker 都不記錄共同連結的網址，因為連結本身就是存取權限。
- 每小時的排程補寫備份紀錄。每天 03:30（台北時間）清除刪除滿 30 天的作品，以及超過 24 小時且沒有任何版本或草稿使用的檔案。Settings → Admin 會顯示上次執行的時間。停止超過 3 小時、清理失敗，或超過 2 天沒有備份時，右上角的 Inbox 會通知。D1 或 R2 暫時故障時，排程會自己再試三次，每次失敗都有一筆 `storage_unavailable` 並附上原因。偶爾出現不需處理。
- 每小時的排程也會核對資料庫與備份紀錄。資料庫比較舊時會警告，每日清理也不會執行，因為無法判斷哪些檔案還有用。依第 7 節 A 重建。
- 清單的縮圖拍好時有一筆 `thumbnail`，失敗時是 `thumbnail_failed`，並附上原因。一直顯示圖示時先看這裡。**每一件都失敗、原因是等不到 `html[inert]`** 時，通常是網域的機器人防護擋住了截圖，因為 [Browser Run 的請求一律會標示為機器人](https://developers.cloudflare.com/browser-run/faq/)。Cloudflare 預設不擋，開了 Bot Fight Mode 之類的功能才會。單獨放行 Browser Run 的規則只有 Enterprise 方案能設定，其他方案要關掉那項功能。原因是 `HTTP 429` 時是超過方案的上限，會自動再試，次數用完則由下一次整點的排程補拍。單獨一件失敗則是那件作品在 20 秒內載入不完，隔天會再試。
- 程式出錯時，可用 `pnpm wrangler rollback --env production` 回到上一版。這不會還原資料庫。密鑰可能一起回到當時的值，所以用 Google 登入時，再執行一次 `pnpm run google`。`journal/` 裡已有舊程式不認得的資料夾時（例如 `tags/`），舊程式會警告資料庫比較舊，也無法重建。資料沒有遺失，更新到新的程式就會恢復。

  **開放過試用時，不要直接回到還沒有試用功能的版本。** 那時的程式不認得其他人：他們的 token 不再有期限與限制，作品紀錄也會混進你的 `journal/`，之後無法清理或重建。有 `member` 時不要回到那些版本，改為修正後重新部署。否則先按 Close trials 和 End all，等到下一次整點排程執行完，在 `apps/api` 用以下指令確認是 0 再回復：

  ```sh
  pnpm wrangler d1 execute DB --env production --remote --command \
    "SELECT COUNT(*) FROM workspaces WHERE id <> 'default'"
  ```

## 9. 自動部署（選用）

[Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) 會在 `main` 更新時執行測試，通過後執行 `pnpm release`。

**只連接 `keepstuff-manage`。** `pnpm release` 會依序部署三個 Worker，若都連接，每次會重複部署。

1. 在 Cloudflare 後台開啟 **Workers & Pages → keepstuff-manage → Settings → Builds**，按 **Connect**，選擇 GitHub repo。
2. 填入以下設定：

   | 欄位                  | 值                             |
   | --------------------- | ------------------------------ |
   | Git branch            | `main`                         |
   | Build command         | `pnpm check`                   |
   | Deploy command        | `pnpm release`                 |
   | Root directory        | 留空或 `/`                     |
   | Enable Preview Builds | 關閉。其他分支不應使用正式資料 |
   | API token             | Create new token               |

3. 到 **My Profile → API Tokens** 編輯剛建立的 token，加上 **Account → D1 → Edit** 與 **Account → Queues → Edit**。[自動產生的 token](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/) 沒有這兩項權限，無法更新資料庫，也無法設定縮圖的佇列。

部署紀錄在 `keepstuff-manage` 的 **Deployments → View build history**。測試失敗時不會部署，線上維持原本的版本。

自動部署不會改變網站是否開放：

- 只有公開清單正常回應時才部署。網站在維護模式、故障或無法連線時都會停止，改由你在本機執行 `pnpm release`。
- 部署時沿用線上的維護設定。檢查後才進入維護模式，也不會被重新開放。

## 10. 開放試用（選用）

別人可以用 Google 登入你的網站，試用 24 小時。**預設是關閉的**，要到 Settings → Admin 開啟才有人能進來。不必建立資料庫或 bucket，也不必另外維護：過期的資料每小時自動刪除。

| 項目     | 每位試用者的上限                                                 |
| -------- | ---------------------------------------------------------------- |
| 時間     | 從第一次登入起 24 小時，重新登入不會延長。結束後 30 天內不能再試 |
| 作品     | 3 件，每件 5 版，每版 1 MB、20 個檔案                            |
| 總用量   | 上傳 60 次共 20 MB，變更 200 次，刪除作品也不會歸還              |
| 分享     | 不能分享。預覽網址最多 1 小時，並且不會超過試用結束的時間        |
| 同時人數 | 200 人，可在 Settings → Admin 改為 10 到 500 人                  |

**開放試用時：**

1. 依第 3 節設定 Google 登入。使用 Cloudflare Access 的網站要先拿掉 Access，否則試用者到不了登入頁。
2. 看一次你網站的 `/privacy`。它說明會存哪些資料、存多久、誰看得到，登入頁與首頁都連到這裡。內容依程式的行為寫成，也說明這裡只供體驗、沒有客服，不會列出你的姓名或聯絡方式。改過程式或限制時要一起改，文字在 `apps/web/src/pages/privacy.tsx`。它不是法律意見，你所在的地方另有規定時請自行補充。
3. 在 Google Cloud 的[品牌設定](https://console.developers.google.com/auth/branding)填入首頁 `https://ks.ericts.com`、隱私權政策 `https://ks.ericts.com/privacy`，並把 `ericts.com` 列為已授權網域。[Google 要求](https://support.google.com/cloud/answer/15549049)對外的正式版都要有。同一頁的支援 Email 會顯示給登入的人。
4. 建議在 Google Cloud 同意畫面的「目標對象」把應用程式發布為正式版，它才是給所有人用的狀態。KeepStuff 只要求姓名、頭像、Email 與基本登入，依 [Google 的說明](https://support.google.com/cloud/answer/15549945)，測試狀態下使用者也不必在測試名單內。先用名單外的帳號登入一次確認。
5. 到 Settings → Admin 的 Trials 按 Open trials。登入頁與首頁這時才會出現試用的入口。

**停止試用時**，按 Close trials，新的人就進不來，已經開始的人可以用到時間結束。要立刻結束所有人，再按 End all。頁面、檔案和帳號資料會馬上刪除。

**讓某個人留下來時**，把他的身分從 `trial` 改成 `member`。在他的試用結束前，於 `apps/api` 執行：

```sh
pnpm wrangler d1 execute DB --env production --remote --command \
  "UPDATE guests SET role = 'member' WHERE user_id = (SELECT id FROM \"user\" WHERE email = '對方的 Email')"
```

原有的作品、token 與登入都照舊，不會搬移。他不再有期限，也不會被清理或 End all 刪除。上表的限制改為：

| 項目     | 每位 `member` 的上限                                         |
| -------- | ------------------------------------------------------------ |
| 作品     | 100 件，每件 100 版，每版 50 MB、100 個檔案                  |
| 總容量   | 檔案共 500 MB，刪除作品會歸還                                |
| 每天     | 變更 1000 次，其中上傳 500 次共 500 MB。台灣時間早上 8 點重新計算 |

數字在 `packages/core/src/limits.ts` 的 `MEMBER`。目前 `member` 還有這些限制：

- 作品只有他自己看得到，**還不能分享**。
- **沒有備份。** 你的 `keepstuff export` 與 `journal/` 不包含他的作品，他刪除的作品也會立刻消失。他可以用自己的 token 執行 `keepstuff get` 下載。
- 費用由你付。R2 每月 10 GB 內免費，約等於 20 位用滿容量的 `member`。

**刪除一個人時**，試用者在 Settings → Admin 按 End。`member` 則刪除他的帳號，他會立刻被登出，作品、token 與檔案在一小時內跟著刪除，無法復原：

```sh
pnpm wrangler d1 execute DB --env production --remote --command \
  "DELETE FROM \"user\" WHERE email = '對方的 Email'"
```

**作品 ID 不能重複。** 所有人共用同一組 ID。你想用的 ID 被別人占用時，換一個，或先結束他的試用。

**留下的資料。** 試用期間會保存姓名、Email、頭像網址與 Google 帳號代號，用來登入，讓對方在右上角看到自己用的是哪個帳號，也讓你在 Settings → Admin 看到是誰（不含頭像）。姓名與頭像也留給日後標示作者。結束後資料庫只留一個由帳號代號算出的代碼 30 天，防止同一個人重複試用。D1 的時光回溯可能保留已刪除的資料最多 30 天，Workers Logs 的紀錄最多 7 天，裡面有作品 ID，沒有姓名與 Email。

**費用。** 上表的限制讓每個人的用量很小，但擋不住惡意的大量請求：Worker 執行後才拒絕的請求也會計次。Workers 免費方案每天 10 萬次，用完就停到隔天（台灣時間早上 8 點），不會收費，但你的網站也會停。開放前建議在 Cloudflare 後台設定：

- **花費上限**（付費方案）：**Billing → Spend Management → Workers → Edit the spending limit**。到達金額後，帳號裡所有 Worker 都會停止，直到下個帳單週期或你調高上限。計算有延遲，可能稍微超過。R2 不在這個上限內，但檔案只能經由 Worker 讀寫。
- **請求限制**：網域的 **Security rules → Create rule → Rate limiting rules**。Worker 執行前就擋下，不計次。免費網域只有一條規則，而且套用到整個網域。例如同一個 IP 在 10 秒內超過 200 次就封鎖。

發現異常時按 Close trials。

**還原你的資料時**，Start rebuild 會先結束所有試用，避免他們占用的 ID 擋到你的作品。`member` 不會被結束，但他們在還原時間點之後的變更可能遺失。**在還原點之後才改成 `member` 的人會變回 `trial`**，要先依第 7 節 A 的第 3 步改回來，否則會被刪除。試用是否開放也會回到當時的設定，重新開放網站前到 Trials 確認。重建顯示有作品衝突時，也可能是 `member` 用了同一個 ID。他的作品會保留，你的那件不會恢復，每日清理也會暫停。要解除時：

1. 依第 7 節取回你要的舊內容，換一個 ID 發布。
2. 沒有 `journal/deletions/<ID>.json` 時，依第 7 節「無法讀取的紀錄」的格式寫入一份，表示你的那件已刪除。這樣它以後不會再出現，舊的分享紀錄也不會生效。
3. 刪除 `journal/versions/<ID>/` 列出的每個紀錄。

這個 ID 之後就不能再用。日後這位 `member` 離開時，Settings 可能警告資料庫比較舊，再重建一次即可。
