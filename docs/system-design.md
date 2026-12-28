# KeepStuff 系統設計

> v0.6 · 2026-12-29 · 已部署到 `ks.ericts.com`。部署方式見[部署、備份與還原](operations.md)
>
> **Create with AI. Keep what matters.** 讓一次有價值的 AI 對話，留下一份能獨立閱讀、嵌入、再編輯的互動網頁。

**相較 v0.1 的主要改變**

| 項目         | v0.1                 | 目前                                         |
| ------------ | -------------------- | -------------------------------------------- |
| 分享連結     | 轉址到固定版本       | 共同連結網址不變，顯示最新版並提示更新       |
| 可見範圍     | 發布即公開並列在清單 | 發布後只有作者看得到，再選擇以連結分享或公開 |
| 版本時間     | 只存在紀錄中         | 所有顯示版本的地方都附上時間                 |
| 資料來源     | 私有 Git 內容庫      | D1 存紀錄，R2 存檔案                         |
| 讀者網站     | 每次發布重建整站     | Worker 依請求查 D1、從 R2 讀檔               |
| 發布範圍     | 整站快照與部署切換   | 只上傳該作品的新檔案，一筆交易切換           |
| 管理介面     | 只在本機             | 遠端網頁，需登入，手機可用                   |
| 草稿         | Git 目錄             | `save` 是正式功能，和 `publish` 分開         |
| 可編輯原始碼 | 未定義與版本的關係   | 可隨每一版私下保存                           |

**代價：** 讀者開啟頁面會依賴 Worker、D1 和 R2 正常運作，寫入 API 也會放上網路。備份、匯出與登入因此列入第一版。

## 1. 使用者會得到什麼

Eric 請 Codex 解釋 Next.js 圖片和字型的載入順序。Codex 做出一份可操作的網路瀑布圖。Eric 說「先保存」，AI 把它存成草稿。Eric 試過後請 AI 發布成 v1，此時仍只有 Eric 看得到。他在管理介面選擇「知道連結的人」，把**共同連結**分享給朋友，再把**固定版**嵌入部落格。

三個月後，Eric 換另一個 Agent，說「找出那篇教學，加上字型載入失敗的模擬」。Agent 找到作品，取回原始檔，修改、預覽，取得同意後發布 v2。朋友正開著的頁面會提示有新版，之後打開同一個連結也會看到 v2，原文章仍重現 v1。若 Eric 在管理介面刪除這篇教學，兩種連結都停止供應，其他作品不受影響。

**成功標準：** 關掉 AI、CLI 和作者的電腦後，讀者仍能使用教學。作者換機、換模型或換託管商後，仍能取回全部檔案並繼續編輯。

| 狀態       | 範圍                                                                                                                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 已確認     | 單一 HTML 或完整目錄、一個指令發布、直接閱讀、第三方 iframe、不變的共同連結與固定版本、開啟中的頁面提示更新、發布後預設只有自己可見、可用連結分享或完全公開、版本附上時間、AI 查找和更新、管理介面刪除。採用 D1 與 R2。第一版要能長期使用。以 Playwright 驗證瀏覽器行為。 |
| 實作時採用 | `save` 與 `publish` 分開、遠端管理介面、Cloudflare Access 登入、刪除後的保留期限、每日異地備份。                                                                                                                                                                          |
| 延後       | 多人登入與權限、限定特定人觀看、Email 或訂閱通知、評論、付費方案、草稿歷史、全文與語意搜尋、MCP Server、自動產生文字版。資料表已保留工作區與建立者欄位。                                                                                                                  |

第一版仍是單一作者。但同一位作者可能同時使用多個 Agent 和裝置，因此**從第一天就支援並行寫入**。

## 2. 為什麼用 D1 和 R2

| 路線                                            | 優點                                         | 不選或選擇的原因                                                   |
| ----------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------ |
| 私有 Git + 靜態託管                             | 離線編輯、讀者端簡單                         | 發布成本隨歷史增加。寫入要鎖整個內容庫。舊部署和回滾會讓刪除變複雜 |
| **D1 + R2 + Workers（採用）**                   | 交易、查詢、單篇發布、立即撤回，不必維護主機 | 綁定 Cloudflare，以匯出格式和集中的資料存取模組降低搬遷成本        |
| PostgreSQL + S3                                 | 並行寫入與複雜查詢能力更強                   | 目前用量不需要，維護與費用較高                                     |
| 採用 [Plannotator](https://artifactserver.com/) | 已有會員、評論、版本比較、MCP                | 適合團隊審稿，超出單人出版的需求                                   |

D1 只存文字紀錄，HTML、圖片、字型和原始碼都放 R2。每個 D1 資料庫[一次處理一個查詢](https://developers.cloudflare.com/d1/platform/limits/)，以第 10 節的用量來說足夠。若查詢開始排隊、需要大量同時寫入或跨表統計，再評估 PostgreSQL。

Git 仍用來管理 KeepStuff **工具本身的程式碼**，使用者的作品不進入這個 repository。

## 3. 系統邊界

```mermaid
flowchart TD
    A["作者與 AI Agent"] -->|"CLI + token"| P["管理 Worker：API 與管理介面"]
    U["作者的瀏覽器"] -->|"Cloudflare Access 登入"| P
    P -->|"作品、版本、草稿"| D[("D1")]
    P -->|"檔案、重建紀錄"| R[("R2 私有 bucket")]
    V["讀者、AI"] -->|"ks：共同連結、公開清單"| P
    P -->|"轉交公開頁面"| C["內容 Worker：只能讀取"]
    V -->|"ksusercontent：固定版、嵌入"| C
    C -->|"查狀態與檔案位置"| D
    C -->|"讀檔"| R
    P -->|"每日匯出"| B["Cloudflare 以外的備份"]
```

| 元件        | 職責與限制                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent Skill | 教 Agent 產生語意化 HTML、預覽、查詢既有作品和呼叫 CLI。使用者只說「保存」時不可發布。                                                                              |
| CLI         | Node.js + TypeScript。驗證檔案、計算指紋、上傳、本機預覽、匯出。不直接存取 D1 或 R2。                                                                               |
| 管理 Worker | 唯一的寫入入口。所有版本、權限和刪除規則都在這裡，CLI 與管理介面共用同一套函式。共同連結與公開清單的請求在登入檢查前轉交內容 Worker。另以排程執行補記與清理。       |
| 內容 Worker | 產生共同連結、公開清單，並提供作品檔案。只接受 `GET` 與 `HEAD`，不含任何寫入路由，也不讀取 Cookie。依主機名稱決定有哪些路徑。                                       |
| D1          | 作品目前狀態的唯一依據。建立時以 [`apac`](https://developers.cloudflare.com/d1/configuration/data-location/) 作為位置提示。                                         |
| R2          | 不可變的檔案，以及可重建 D1 的紀錄。bucket 維持[預設的非公開狀態](https://developers.cloudflare.com/r2/buckets/public-buckets/)，讀者只能經由內容 Worker 取得檔案。 |

D1 與 R2 的連結沒有唯讀選項，因此內容 Worker 的唯讀由程式保證，不是由平台強制。

CLI 與兩個 Worker 都以 [Effect](https://effect.website) 撰寫，錯誤、重試與並行都用同一種方式表達。API 的路徑、輸入、回應與權限只在 `packages/core/src/api.ts` 定義一次：管理 Worker 依它實作，CLI 的用戶端由它產生。其中 `effect/http-api`、`effect/cli` 與 `effect/sql` 仍標示為 unstable，小版本也可能改變用法，因此所有 Effect 套件固定在同一個確切版本，升級時一起更新並跑完全部測試。管理介面只用 React，不載入 Effect。

系統使用**兩個不同的主機名稱**：

| 主機名稱                   | 內容                                                          |
| -------------------------- | ------------------------------------------------------------- |
| `ks.ericts.com`            | KeepStuff 自己的頁面：管理介面、API、共同連結外框、公開清單   |
| `ksusercontent.ericts.com` | 作者做的 HTML：固定版、作者預覽。讀者通常只在 iframe 裡載入它 |

**作者做的檔案在 `ks.ericts.com` 上一律是 404，用 `http://` 開啟也一樣。** 內容 Worker 只認得這兩個完整的來源，其他位址都是 404。`http://` 一律轉到 `https://`，`ks` 另外回傳 HSTS。 共同連結外框和管理介面同源，因此外框只能執行 KeepStuff 自己的程式，見 9.2 節。作品的隔離來自沙箱與獨立主機名稱，日後開放其他人發布時，再把作品移到分開註冊的網域。兩者都關閉 [`workers.dev`](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) 與[預覽網址](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/)，避免有人繞過正式網域的登入與設定。

SQL 集中在單一資料存取模組。第一版不另外建立多供應商抽象層。

## 4. 資料模型

### 4.1 規則

- **作品 ID** 是 CLI 在建立作品時產生的 16 碼隨機字元（80 位元），不含作品名稱，因此同名作品不會混在一起。建立後不可更改，刪除後不可重用。ID 只說明是哪一份作品，**不是權限**，讓讀者看到也沒關係。以前自行命名的 ID 繼續有效，格式為 `[a-z0-9]+(-[a-z0-9]+)*`，最長 64 字元。
- **可見範圍**分成 `private`、`link`、`public`，預設為 `private`。發布不會改變可見範圍。
- **分享金鑰**是另一組 16 碼隨機字元，和 ID 無關。以連結分享的作品要有金鑰才能開啟，`public` 作品只需要 ID。從 `private` 改為分享時產生，改回 `private` 就作廢，下次分享產生新的。`link` 和 `public` 互換時保留。
- **版本**由 1 開始遞增，發布後內容不可修改。改標題或標籤也會產生新版。
- **草稿**每件作品只有一份，保存時檢查修訂號，避免 Agent 互相覆蓋。
- **檔案**分成 `site`（公開成品）和 `source`（選填的可編輯原始碼）。`source` 永遠不經內容 Worker 提供。
- **入口**一律是最上層的 `index.html`。單一 HTML 檔上傳時會改用這個檔名。
- **指紋**由排序後的檔案種類、路徑、SHA-256，以及標題、摘要、標籤計算，不含時間與本機路徑。
- **版本時間**是該版發布成功的時間，由管理 Worker 產生，不採用作者電腦的時鐘。之後不可修改，重試也回傳原本的時間。
- 時間一律存 UTC 的 ISO 8601 字串，顯示時轉成觀看者的當地時間。

### 4.2 D1 資料表

完整定義在 [`migrations`](../packages/store/migrations/)。[D1 預設強制檢查外鍵](https://developers.cloudflare.com/d1/sql-api/foreign-keys/)，發布流程依賴這項行為。

| 資料表                      | 內容                                         |
| --------------------------- | -------------------------------------------- |
| `items`                     | 每件作品一列：可見範圍、最新版號、草稿修訂號 |
| `versions`、`version_files` | 不可修改的版本，以及每一版的檔案清單         |
| `drafts`、`draft_files`     | 每件作品一份草稿                             |
| `blobs`                     | SHA-256 對應到 R2 的位置                     |
| `workspaces`、`api_tokens`  | 工作區，以及 token 的雜湊與權限              |
| `system_state`              | 上次異地備份、上次排程工作，以及清理的問題   |

| 欄位                                                   | 用途                                                                                         |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `items.latest_version`                                 | 0 表示只有草稿、尚未發布。已分享的作品只要更新這個欄位，讀者就會看到新版，沒有另外的部署狀態 |
| `items.public_id`                                      | 分享金鑰，`private` 時為空值。欄位名稱沿用舊版，分享紀錄中稱為 `publicId`                    |
| `items.visibility`                                     | 誰看得到這件作品，見 5.2 節                                                                  |
| `items.sharing_revision`、`sharing_journaled`          | 分享設定的修訂號，以及已寫入重建紀錄的修訂號。兩者不同代表尚待補記                           |
| `versions.published_at`                                | 版本時間                                                                                     |
| `items.deleted_at`                                     | 有值即撤回。這一列會永久保留，防止 ID 重用                                                   |
| `versions.journaled_at`、`items.tombstoned_at`         | 空值代表 R2 的重建紀錄尚未寫入，由排程補上                                                   |
| `api_tokens.revocation_journaled_at`                   | 同上，用於撤銷 token                                                                         |
| `items.has_conflict`                                   | 重建或匯入時，版本號已用於其他內容，見 10.2 節                                               |
| `blobs.r2_key`                                         | 實際檔案位置。每次上傳使用新的位置，避免清理舊檔時誤刪剛上傳的檔案                           |
| `blobs.missing_since`                                  | 有值代表 R2 已找不到這個檔案。重新上傳相同內容就會修復所有用到它的版本                       |

### 4.3 R2 內容

```text
blobs/{sha256}/{uploadId}          # 檔案，寫入後不修改
journal/versions/{id}/{n}.json     # 該版的完整紀錄、時間與檔案位置
journal/sharing/{id}/{rev}.json    # 每次變更後的可見範圍與分享金鑰
journal/deletions/{id}.json        # 刪除紀錄，永久保留
journal/revocations/{token}.json   # 已撤銷 token 的識別碼，不含 token
```

`journal/` 讓已發布版本、可見範圍、刪除與 token 撤銷能在 D1 遺失或還原後重建。內容相同的檔案只存一份。

**版本紀錄不會被另一個版本覆寫。** D1 還原後若還沒重建就發布，版本號會重複使用。此時 `journal/` 裡的紀錄是舊版本僅存的線索，所以保留它，並把新版本標示為待補記，直到有人處理。分享紀錄同樣不覆寫：還原後還沒重建時，停止分享會排在所有舊紀錄之後，其他決定則不寫入，重建後以 `journal/` 為準，要分享須重新設定。

## 5. 公開網址與分享

以下以用連結分享的作品為例，`7k2m9x4qpt3vhd8w` 是作品 ID，`m4x8c2vn6r1tq9zb` 是分享金鑰。`public` 作品的網址不含金鑰：共同連結是 `/a/7k2m9x4qpt3vhd8w`，固定版是 `/a/7k2m9x4qpt3vhd8w/v/2/`。

| 主機名稱        | 路徑                                      | 意義                                                       | `Cache-Control` |
| --------------- | ----------------------------------------- | ---------------------------------------------------------- | --------------- |
| `ks`            | `/a/7k2m9x4qpt3vhd8w?sk=m4x8c2vn6r1tq9zb` | **共同連結**，網址不變，顯示目前最新版                     | `no-cache`      |
| `ks`            | `/a/{ID}/versions.json?sk={金鑰}`         | 最新版號，以及每一版的時間與固定連結                       | `no-cache`      |
| `ks`            | `/explore/`                               | 可搜尋的公開清單，只含 `public` 作品，顯示最後更新時間     | `no-cache`      |
| `ks`            | `/explore/index.json`                     | `public` 作品的 ID、標題、摘要、標籤、版本、更新時間與連結 | `no-cache`      |
| `ksusercontent` | `/a/{金鑰}/v/2/`                          | **固定版連結**，v2 的互動網頁，適合引用和嵌入              | `no-cache`      |
| `ksusercontent` | `/a/{金鑰}/v/2/manifest.json`             | v2 的時間與公開檔案清單，不含 `source`                     | `no-cache`      |
| `ksusercontent` | `/p/{token}/`                             | 作者專用的臨時預覽，見 5.4 節                              | `no-store`      |

兩個主機名稱的路徑不重疊。例如固定版的路徑在 `ks` 上是 404，共同連結的路徑在 `ksusercontent` 上也是 404。固定版的資料夾網址保留結尾斜線，讓相對路徑正確。作品根目錄的 `manifest.json` 是保留檔名，驗證時會拒絕同名檔案。

**ID 與金鑰分開**，所以 ID 可以一直不變，收回權限時只要換掉金鑰。日後若開放指定的人登入觀看，同一個網址可以對登入的人看身分、對其他人看金鑰，不必再換格式。

**固定版把金鑰放在路徑**，因為作品載入 `./main.js` 這類相對路徑時，瀏覽器不會帶上 `?sk=`。

**舊連結**（`/a/{名稱}-{隨機字元}/`）繼續有效，會轉址到同一作品目前的網址。舊的固定版網址不變。

缺少金鑰、金鑰錯誤和作品不存在，都回傳相同的 404，並提示向分享的人索取完整連結。

### 5.1 共同連結

共同連結是 KeepStuff 提供的外框頁，以 iframe 顯示最新的固定版。**不轉址到固定版**，否則讀者重新整理、加入書籤或複製網址列後，就會停在舊版。最新版也不直接從這個路徑提供檔案，避免舊 HTML 載入新版資源。

1. 伺服器產生外框時直接填入最新版的 iframe、標題、摘要、**版本與時間**，以及固定版連結。不執行 JavaScript 的讀者和 AI 仍能找到內容。
2. 頁面顯示期間每 60 秒讀取一次 `versions.json`，切回分頁時也立即檢查。隱藏時停止檢查。
3. 發現新版時顯示「有新版 v3，2026-12-28 15:30 更新」與更新按鈕。**不自動重新載入**，避免打斷閱讀或清除互動狀態。
4. 按下更新後替換 iframe 與外框上的版本時間，網址不變。
5. 檢查得到 404 時移除 iframe 並顯示「作品已停止分享或刪除」。得到 503 或斷線時保留目前內容，延長間隔後重試。

保存草稿不會觸發提示，只有發布才會。外框會把網址中的 `#段落` 傳給 iframe。沒有開著頁面的讀者，要到下次打開才會看到新版，第一版不主動通知。

**作者從作品清單點開已分享的作品，看到的就是這一頁**，因此網址列上的網址可以直接複製給別人。登入過管理介面的瀏覽器會多顯示「管理」連結，通往管理頁 `/artifact/{ID}`。舊的 `/items/{ID}` 會轉到這裡。這只依據瀏覽器裡的一個記號決定是否顯示，開啟後仍需登入。

### 5.2 可見範圍

發布與分享是兩個動作。發布建立新版本，分享決定誰能看到。

| 設定                           | 誰看得到                   | 適合                   |
| ------------------------------ | -------------------------- | ---------------------- |
| **只有自己** `private`（預設） | 登入管理介面的作者         | 剛做好、還在確認的內容 |
| **知道連結的人** `link`        | 拿到連結的任何人，不需登入 | 給特定對象參考的文件   |
| **公開** `public`              | 任何人，並出現在公開清單   | 教學與公開文章         |

- **分享後，之後發布的版本會立即出現在同一個共同連結。** 還不想讓讀者看到的修改應使用 `save`。
- 改回 `private` 後，共同連結、所有固定版本與既有的 iframe 都回傳 404，而且**永久失效**。再次分享會產生新連結，已傳出的連結要重傳，嵌入的網頁要重貼。連結傳錯人時，停止後再分享即可。
- 從 `public` 改為 `link` 後，不含金鑰的網址與嵌入都會失效，拿到新連結的人才能開啟。從 `link` 改為 `public` 時，原連結仍有效。
- **`link` 不等於私密。** 連結可以被轉傳，不應用於機密內容。限定特定人觀看需要讀者登入，屬於延後項目。
- `link` 作品回傳 `X-Robots-Tag: noindex`。這只是請搜尋引擎不要收錄，不是存取限制。
- 分享後，拿到共同連結的人也能開啟同一作品的其他固定版本。第一次分享前若已有多個版本，確認畫面要列出這些版本。

### 5.3 版本與時間

版本號說明先後順序，時間說明內容有多新，因此兩者一律一起顯示。

| 位置                                  | 顯示內容                                 |
| ------------------------------------- | ---------------------------------------- |
| 共同連結外框                          | `v2 · 2026-12-28 15:30 更新`             |
| 新版提示                              | 新版的版本與時間                         |
| 管理介面的版本歷史                    | 每一版的版本、時間、標題，並標示目前版本 |
| 管理介面的草稿                        | 最後保存時間，並與最新版的時間區分       |
| 公開清單與作品清單                    | 最新版的時間                             |
| CLI、`versions.json`、`manifest.json` | `publishedAt`，使用 UTC                  |

外框以 `<time datetime="…">` 保存 UTC 時間，再由瀏覽器轉成讀者的當地時間。沒有 JavaScript 時顯示 UTC 並標明時區。相對時間，例如「5 分鐘前」，只能作為輔助，完整日期必須看得到。

固定版連結直接顯示作品本身，不加外框，因此時間由 `manifest.json` 提供。變更可見範圍不會改變版本時間。把 v1 的內容重新發布成 v3 時，v3 使用新的發布時間。

### 5.4 作者預覽

`ksusercontent.ericts.com` 不處理登入。作者從管理介面查看 `private` 作品或草稿時，管理 Worker 產生 1 小時有效的簽章網址 `/p/{token}/`，放入沙箱 iframe。

- Token 以兩個 Worker 共用的密鑰簽章，內容包含作品、版本或草稿修訂號，以及到期時間。只能讀取 `site` 檔案。
- 內容 Worker 仍要查 D1 確認作品未刪除，並套用與正式頁面相同的 CSP 和 `noindex`。
- 臨時網址不可作為分享連結。管理介面在到期前重新產生。

### 5.5 讀取流程

內容 Worker 用一個 D1 查詢同時確認「作品為 `public`，或作品為 `link` 且金鑰相符、作品未刪除、版本存在、檔案存在」，再從 R2 串流回傳。`ETag` 使用檔案的 SHA-256。`no-cache` 允許瀏覽器保存副本，但每次使用前都要重新確認，因此內容未變時回 304，停止分享或刪除後回 404。

**回應不放進邊緣快取**，換取停止分享與刪除後立即生效。內容 Worker 只快取 1 MB 以下檔案的**位元組**，省去重複讀取 R2：

- 每次請求仍先查 D1，通過後才讀快取，因此停止分享與刪除一樣立即生效。
- 以 SHA-256 為鍵，內容不會過期，也不含「誰能看」的資訊。只有內容 Worker 的程式讀得到。
- 最多保留 24 小時。作品清除後，位元組可能在快取中多留一天，但沒有網址能取得。
- 快取失效時直接讀 R2，不影響讀者。

| 情況                                               | 回應                                                           |
| -------------------------------------------------- | -------------------------------------------------------------- |
| 作品、版本或檔案不存在、尚未分享、停止分享或已刪除 | 相同的 404 頁面，不透露原因                                    |
| D1 或 R2 暫時失效                                  | 503 加 `Retry-After`，不可誤報為 404，也不可略過權限與刪除檢查 |

## 6. CLI 與 API

### 6.1 CLI

```sh
keepstuff validate ./lesson --json
keepstuff preview ./lesson

keepstuff save ./lesson --title "Next.js 載入順序" --json                  # 新作品，回傳產生的 ID
keepstuff save ./lesson --id 7k2m9x4qpt3vhd8w --expected-revision 1 --json

keepstuff publish ./lesson --json                                         # 新作品，直接發布
keepstuff publish ./lesson --source ./src --id 7k2m9x4qpt3vhd8w --expected-version 1 --json
keepstuff publish --draft --id 7k2m9x4qpt3vhd8w --expected-version 1 --json

keepstuff share 7k2m9x4qpt3vhd8w --to link --expected-version 2 --json     # 知道連結的人
keepstuff share 7k2m9x4qpt3vhd8w --to public --expected-version 2 --json   # 公開
keepstuff share 7k2m9x4qpt3vhd8w --to private --json                       # 停止分享

keepstuff list --query "字型" --json
keepstuff get 7k2m9x4qpt3vhd8w --out ./edit --json      # 加 --draft、--version 1 或 --source
keepstuff history 7k2m9x4qpt3vhd8w --json
keepstuff export --out ./backup
keepstuff import ./backup                             # 只能在維護模式執行
keepstuff login --url https://ks.ericts.com
keepstuff manage                                      # 開啟遠端管理介面
keepstuff skill install                               # 安裝或更新 Agent Skill
```

- **不帶 `--id` 就是新作品**，CLI 產生 ID，所以新作品不可能存進既有的作品。帶 `--id` 時作品必須存在，並要說明取代的是哪一個版本或修訂。
- `save` 更新草稿，不產生版本。`publish` 建立版本，但不改變可見範圍。`share` 才會變更誰看得到。
- 作品已分享時，`publish` 會讓讀者立即看到新版。CLI 要先顯示目前的可見範圍，Agent 必須取得使用者同意。
- `share` 必須由使用者明確要求，並使用具有 `share` 權限的 token。新 token 預設不含此權限，作者可以只在管理介面分享。
- `publish --draft` 發布 CLI 剛讀到的那份草稿。若期間草稿已被更新，回傳衝突。發布後草稿仍保留，內容與最新版相同時顯示為「無未發布修改」。
- `private` 作品的 `shareUrl` 與 `versionUrl` 為 `null`，Agent 改為提供 `manageUrl`。分享後預設回報 `shareUrl`。使用者要引用或嵌入特定內容時，才提供 `versionUrl`。
- `get` 預設取最新發布版，並回報基準版本與修訂號。目標目錄非空時拒絕覆寫。
- `preview` 在本機以和正式環境相同的安全標頭顯示作品。管理介面可預覽任一版本與目前草稿。
- 不代為執行專案的安裝或建置指令。框架專案先由作者或 Agent 建置，再把成品作為輸入。
- `--json` 的結果寫到 stdout，進度寫到 stderr，失敗時回傳非零退出碼。輸出不含憑證。
- Skill 編譯在 CLI 裡，兩者一起更新。安裝的檔案由 CLI 管理，更新時直接取代。CLI 偵測 Claude Code 與 Codex，並記住另外指定的資料夾，一次更新全部。不做成 plugin，因為 plugin 與 CLI 分開更新，版本會對不上。過期時只提醒，由使用者決定何時更新。
- **CLI 與 token API 不提供刪除功能。**

已用連結分享的作品發布 v2 後，回傳以下資訊：

```json
{
  "ok": true,
  "id": "7k2m9x4qpt3vhd8w",
  "version": 2,
  "publishedAt": "2026-12-28T07:30:00Z",
  "visibility": "link",
  "manageUrl": "https://ks.ericts.com/artifact/7k2m9x4qpt3vhd8w",
  "shareUrl": "https://ks.ericts.com/a/7k2m9x4qpt3vhd8w?sk=m4x8c2vn6r1tq9zb",
  "versionUrl": "https://ksusercontent.ericts.com/a/m4x8c2vn6r1tq9zb/v/2/",
  "manifestUrl": "https://ksusercontent.ericts.com/a/m4x8c2vn6r1tq9zb/v/2/manifest.json",
  "journalPending": false
}
```

### 6.2 API

| 方法與路徑                                                      | 用途                                   | 權限                            |
| --------------------------------------------------------------- | -------------------------------------- | ------------------------------- |
| `GET /api/v1/items`                                             | 列出與搜尋，支援分頁                   | `read`                          |
| `GET /api/v1/items/{id}`                                        | 作品、可見範圍、草稿狀態、各版本與時間 | `read`                          |
| `GET /api/v1/items/{id}/versions/{n}`                           | 該版完整紀錄                           | `read`                          |
| `GET /api/v1/items/{id}/versions/{n}/files/{kind}/{path}`       | 下載檔案，含原始碼                     | `read`                          |
| `GET /api/v1/items/{id}/draft`、`.../draft/files/{kind}/{path}` | 取回草稿                               | `read`                          |
| `GET /api/v1/deletions`                                         | 供匯出使用的刪除清單                   | `read`                          |
| `POST /api/v1/blobs/missing`                                    | 傳入 SHA-256 清單，回傳需要上傳的檔案  | `write`、`publish` 或 `restore` |
| `PUT /api/v1/blobs/{sha256}`                                    | 上傳單一檔案                           | `write`、`publish` 或 `restore` |
| `PUT /api/v1/items/{id}/draft`                                  | 保存草稿                               | `write`                         |
| `POST /api/v1/items/{id}/versions`                              | 發布                                   | `publish`                       |
| `PUT /api/v1/items/{id}/sharing`                                | 變更可見範圍                           | `share`                         |
| `POST /api/v1/backups`                                          | 記錄異地備份完成的時間                 | `read`                          |
| `POST /api/v1/restore/records`                                  | 匯入一筆備份紀錄，只在維護模式有效     | `restore`                       |
| `PUT /admin/api/items/{id}/sharing`                             | 變更可見範圍                           | 管理介面登入                    |
| `POST /admin/api/items/{id}/versions/{n}/restore`               | 把舊版內容重新發布成新版               | 只限管理介面登入                |
| `POST /admin/api/items/{id}/previews`                           | 產生臨時預覽網址                       | 只限管理介面登入                |
| `DELETE /admin/api/items/{id}`                                  | 刪除作品                               | 只限管理介面登入                |
| `POST`、`DELETE /admin/api/tokens`                              | 建立、撤銷 token                       | 只限管理介面登入                |
| `GET /admin/api/system`、`POST /admin/api/system/rebuild`       | 系統狀態，以及在維護模式中重播紀錄     | 只限管理介面登入                |

| 錯誤碼                               | HTTP         | Agent 應該怎麼做                                   |
| ------------------------------------ | ------------ | -------------------------------------------------- |
| `INVALID_INPUT`                      | 422          | 依檔名與原因修正                                   |
| `UNAUTHORIZED`、`FORBIDDEN`          | 401、403     | 停止並告知使用者                                   |
| `VERSION_CONFLICT`、`DRAFT_CONFLICT` | 409          | 取回最新內容、合併、重新預覽，不可直接改版本號重送 |
| `ITEM_DELETED`                       | 410          | 停止，改用新 ID 需使用者同意                       |
| `MISSING_BLOB`                       | 409          | 重新上傳缺少的檔案後重試                           |
| `UNAVAILABLE`                        | 503          | 稍後以相同參數重試                                 |
| `VERIFY_FAILED`                      | CLI 本機錯誤 | 已發布但公開網址檢查失敗，重試相同指令             |
| `BACKUP_INCOMPLETE`                  | CLI 本機錯誤 | 部分作品沒有備份到，依 `failed` 列出的原因處理     |
| `RESTORE_INCOMPLETE`                 | CLI 本機錯誤 | 部分作品沒有還原，依 `failed` 列出的原因處理       |

D1 或 R2 暫時失效時回傳 `UNAVAILABLE` 與 `Retry-After`，CLI 會自動重試，下載中斷也一樣。`INTERNAL`（500）代表 KeepStuff 自己的錯誤，重試沒有用。

### 6.3 給讀者和 AI 的同一份內容

用原生 `article`、`h1`、`section`、表格、圖說與穩定的段落 ID 保留教學文字。互動元件旁寫出預設結果與推論，讓不執行 JavaScript 的讀者和 AI 仍能理解。模板要支援窄螢幕、鍵盤、深淺色和減少動態效果。

第一版搜尋標題、摘要、標籤和 ID。Skill 要求摘要寫出主題、互動方式與關鍵概念，方便日後用模糊描述找回。

## 7. 發布、衝突與復原

### 7.1 發布流程

1. **本機驗證。** CLI 檢查檔案、相對資源與限制，計算指紋。
2. **上傳檔案。** 詢問缺少哪些檔案，只上傳新內容。管理 Worker 寫入 R2 時附上 SHA-256 供完整性檢查，成功後才寫入 `blobs`。
3. **辨識重試。** 若「預期版本 + 1」已存在且指紋相同，直接回傳原結果。作品已刪除時一律拒絕。
4. **提交交易。** 用一次 D1 [`batch()`](https://developers.cloudflare.com/d1/worker-api/d1-database/) 建立作品（若不存在）、版本、檔案清單，並更新 `latest_version`。任一步失敗就全部取消。**交易成功即為發布完成**，已分享的作品同時對讀者生效。
5. **寫入重建紀錄。** 將該版寫入 R2 的 `journal/`。失敗不影響發布，回傳 `journalPending: true`，由每小時的排程補上。
6. **確認結果。** `private` 作品由 API 讀回版本紀錄。已分享的作品從公開網址檢查固定版與共同連結，`public` 作品另外檢查清單。

### 7.2 防止並行衝突

條件式 `UPDATE` 沒有符合任何資料列時不算錯誤，`batch()` 也就[不會取消](https://developers.cloudflare.com/d1/worker-api/d1-database/)。因此把檢查放進 `NOT NULL` 欄位，條件不符就讓整筆交易失敗：

```sql
INSERT INTO versions (item_id, version, workspace_id, /* 其他欄位 */)
VALUES (
  :id, :expected + 1,
  (SELECT workspace_id FROM items
    WHERE id = :id AND workspace_id = :workspace
      AND deleted_at IS NULL AND latest_version = :expected),
  /* 其他值 */
);
```

草稿用同一種寫法檢查 `draft_revision`。發布草稿時兩個條件都要檢查。交易失敗後，Worker 重新讀取作品狀態，再決定回傳衝突、已刪除、缺檔，或辨識為同一操作的重試。

檔案清單以單一 JSON 參數搭配 `json_each()` 寫入，避免碰到[每個查詢 100 個參數](https://developers.cloudflare.com/d1/platform/limits/)的上限。

### 7.3 變更可見範圍

```sql
UPDATE items
SET visibility = :visibility,
    public_id = CASE WHEN :visibility = 'private' OR visibility = 'private' OR public_id = id
                     THEN :new_key ELSE public_id END,
    sharing_revision = sharing_revision + 1
WHERE id = :id AND workspace_id = :workspace AND deleted_at IS NULL
  AND latest_version > 0 AND latest_version = :expected
  AND visibility <> :visibility;
```

- 分享時檢查最新版本，避免公開作者還沒看過的內容。**停止分享時省略版本檢查**，並將 `:new_key` 設為 `NULL`，讓撤回不會被新版本阻擋。
- 早期直接公開的作品以 ID 作為 `public_id`。ID 不是秘密，所以下次變更可見範圍時換成真正的金鑰。
- 更新 0 列時重新讀取作品。可見範圍已符合要求就回傳成功，其餘依狀態回傳衝突、尚未發布或已刪除。
- 變更後寫入 `journal/sharing/{id}/{rev}.json`。失敗時由排程補記，並在管理介面警告。

### 7.4 失敗情境

| 事件                    | 結果                                                          |
| ----------------------- | ------------------------------------------------------------- |
| HTML 引用不存在的檔案   | 本機驗證失敗，沒有任何線上變更                                |
| 上傳到一半斷線          | 讀者仍看到舊版。重試時只補傳缺少的檔案                        |
| 交易已成功，但回應遺失  | 重送相同指令會得到同一版本，不會多出一版                      |
| 兩個 Agent 都從 v1 更新 | 只有一個建立 v2，另一個收到 `VERSION_CONFLICT`                |
| 發布和刪除同時發生      | D1 依序處理。刪除先完成則發布失敗，發布先完成則刪除需重新確認 |
| 想回到 v1               | 在管理介面還原 v1，內容會發布成 v3                            |
| 分享時剛好有新版本發布  | 若先發布，分享回傳 `VERSION_CONFLICT`，作者確認新版後再送出   |
| D1 或 R2 停止服務       | 讀者看到 503，寫入停止。恢復後不需人工對帳                    |
| D1 變成空的或較舊的狀態 | 一小時內在管理介面警告。每日清理拒絕執行，不會刪除任何檔案    |
| R2 遺失檔案             | 每日清理會發現，並列出受影響的作品。重新匯入備份即可修復      |

### 7.5 清理未使用的檔案

這是唯一會銷毀檔案的工作，而「沒有用到」是由 D1 判斷，所以先確認 D1 可信：**`journal/` 裡只要有一筆 D1 不知道的紀錄，或同一個編號的內容與 D1 不同，就代表 D1 遺失或還原後還沒重建，當天不清除也不刪除任何東西**。每小時的排程也做同樣的核對，讓管理介面及早警告。D1 完全空白但 R2 還有檔案時也一樣。草稿不寫入 `journal/`，因此 D1 只還原到較早時間時，之後保存的草稿不在這項保護內。

確認後，每日排程依序執行：

1. 清除刪除滿 30 天的作品（第 8 節）。一件失敗不影響其他作品，隔天重試。
2. 從 `blobs` 刪除建立超過 24 小時、且沒有版本或草稿引用的紀錄。
3. 同時逐頁讀取 R2 與 `blobs`：刪除建立超過 24 小時、但 `blobs` 沒有對應位置的檔案，並把 R2 已找不到的檔案標示為遺失。檔案不在 D1 記錄的位置、但 R2 有相同內容的另一份時，改用那一份。刪除前再確認 D1 記錄的那一份確實存在，否則保留。
4. 反向核對 `journal/`：D1 認為已寫入、但 R2 已找不到的紀錄改為待補記，由每小時的排程重新寫入。

每次刪除前都會再確認 D1 沒有在清理途中被還原，否則立即停止。

若清理和發布同時發生，外鍵會讓發布失敗並回傳 `MISSING_BLOB`，CLI 重新上傳即可。不會產生缺檔的公開版本。

## 8. 刪除

管理介面提供清單、搜尋、版本與草稿預覽、變更可見範圍、複製共同連結、附時間的版本歷史、還原舊版、刪除、token 管理和備份狀態。

1. 確認框顯示標題、ID、目前的可見範圍、版本數、是否有未發布草稿，並提醒外部連結與 iframe 將失效。
2. 送出時帶上畫面顯示的最新版本與草稿修訂號。若已改變則要求重新確認。
3. 更新 `deleted_at`。交易完成後，共同連結、所有版本、清單和資源立即停止供應，不需要重建網站。
4. 寫入 `journal/deletions/{id}.json`。失敗時管理介面顯示「備份紀錄待完成」，由排程重試。
5. 每次讀取都查詢 D1，因此公開網址會立即回傳 404，不必等待快取到期。

**保留 30 天後清除。** 期間檔案只保留在私有儲存，供人工救援，第一版不提供復原按鈕。到期後刪除草稿、版本、檔案清單、`journal/versions/{id}/` 和 `journal/sharing/{id}/`，再由清理流程移除未被其他作品使用的檔案，最後記錄 `purged_at`。D1 的刪除紀錄與 `journal/deletions/` 永久保留。D1 的還原紀錄和異地備份依各自期限到期，因此介面不可宣稱刪除當下已永久抹除。

我們無法收回第三方下載、讀者已開啟的頁面、瀏覽器離線副本或搜尋引擎的快取。

## 9. 嵌入與安全

```html
<iframe
  src="https://ksusercontent.ericts.com/a/m4x8c2vn6r1tq9zb/v/2/"
  title="Next.js 圖片與字型載入模擬"
  loading="lazy"
  sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
  referrerpolicy="no-referrer"
  style="width:100%;height:640px;border:0"
></iframe>
<a href="https://ksusercontent.ericts.com/a/m4x8c2vn6r1tq9zb/v/2/">開啟完整教學</a>
```

### 9.1 作品頁面

內容 Worker 對每份 HTML 回傳以下政策。`BASE` 是該版本自己的完整網址，例如 `https://ksusercontent.ericts.com/a/m4x8c2vn6r1tq9zb/v/2/`。

```text
default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' BASE; style-src 'unsafe-inline' BASE;
img-src BASE data: blob:; font-src BASE data:; media-src BASE data: blob:; connect-src BASE;
worker-src BASE blob:;
base-uri 'none'; form-action 'none'; frame-ancestors https://ks.ericts.com https:;
sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox
```

- **互相隔離。** `sandbox` 不含 `allow-same-origin`，直接開啟時也是獨立來源。作品不能讀取其他作品的儲存空間，也不能註冊 Service Worker。
- **支援單檔 HTML。** 允許 inline script，因為 AI 產生的單檔作品普遍需要。安全性依靠沙箱的獨立來源、獨立主機名稱和禁止外部連線，不依靠辨識惡意程式碼。
- **字型、模組與本地資料。** 沙箱中的請求屬於跨來源，因此公開檔案加上 `Access-Control-Allow-Origin: *`。這些檔案本來就公開，且回應不使用 Cookie。
- 其他標頭包含 `X-Content-Type-Options: nosniff` 與 `Referrer-Policy: no-referrer`。媒體類型依允許清單決定，不採用上傳者的任意值。

### 9.2 共同連結外框

外框與公開清單是 KeepStuff 自己的程式，不套用 `sandbox`，只載入固定路徑的腳本與樣式：

```text
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self';
frame-src https://ksusercontent.ericts.com;
base-uri 'none'; form-action 'none'; frame-ancestors https:
```

內層 iframe 使用上方相同的 `sandbox` 屬性。作品是獨立來源，不能讀取或改寫外框。外框不接受作品傳來的訊息，標題與摘要以純文字輸出。

外框和管理介面同源，所以外框若能執行外來程式，就可能操作管理介面。因此外框禁止 inline script，也不載入 `ks` 以外的腳本。

### 9.3 支援的作品

| 類型                                           | 第一版                            |
| ---------------------------------------------- | --------------------------------- |
| 單檔 HTML，含 inline CSS 與 JS                 | 支援                              |
| 含 JS、圖片、字型、JSON 的靜態目錄             | 支援，使用相對路徑                |
| 外部 CDN、第三方 API、表單送出                 | 不支援，`validate` 會指出網址     |
| `localStorage`、Cookie、Service Worker、`eval` | 不支援，`validate` 盡可能提出警告 |

### 9.4 管理端

- **登入。** `ks.ericts.com` 由 Cloudflare Access 保護，只允許作者的帳號。例外是使用 token 的 `/api/v1`，以及開放給讀者的 `/a`、`/explore` 與 `/_keepstuff`。Worker 仍要[驗證 `Cf-Access-Jwt-Assertion`](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) 的簽章、`aud`、`iss` 與期限。
- **Token。** `/api/v1/*` 使用隨機 token，D1 只存雜湊。每個 Agent 或裝置使用不同 token，可單獨撤銷。CLI 將 token 存在作業系統的憑證庫，CI 則使用秘密設定。
- **跨站請求。** 管理端的寫入要求檢查 `Origin` 並要求自訂標頭，不開放 CORS。
- **禁止嵌入。** 管理介面設定 `frame-ancestors 'none'`，作品預覽只透過 `ksusercontent.ericts.com` 的沙箱 iframe。
- **紀錄。** 每個寫入要求記錄操作、作品 ID、token 名稱、結果與耗時，不記錄內容、token、作者的 Email 或讀者身分。

### 9.5 輸入限制

CLI 與管理 Worker 都要驗證，不可只相信 CLI。

- 拒絕路徑穿越、絕對路徑、符號連結、大小寫碰撞、`.git`、`.env`、私鑰、未核准的隱藏檔與 `node_modules`。
- 初始上限為單檔 25 MB、每版 500 個檔案、每版共 100 MB。Cloudflare Free 與 Pro 網域的[單次請求上限為 100 MB](https://developers.cloudflare.com/workers/platform/limits/)。
- 標題、摘要和標籤一律當純文字輸出。AI 讀回的作品內容是資料，不是指令。

## 10. 備份、維運與用量

### 10.1 三層保護

| 層級           | 處理的問題                                      | 做法                                                                                    |
| -------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------- |
| D1 Time Travel | 誤改資料、錯誤的 migration                      | 付費方案可還原[最近 30 天](https://developers.cloudflare.com/d1/reference/time-travel/) |
| R2 `journal/`  | D1 遺失，或還原後缺少較新的發布、分享變更與刪除 | 逐筆重播，重建版本、時間、可見範圍和刪除狀態                                            |
| 異地匯出       | 帳號、供應商或 R2 資料遺失                      | 每日執行 `keepstuff export`，增量存到 Cloudflare 以外的位置                             |

匯出內容可匯入空白的安裝，見[還原步驟](operations.md#7-還原)。內容為一般檔案與 JSON，包含所有版本與時間、可見範圍、草稿、原始碼和刪除紀錄。沒有 KeepStuff 也能直接打開 HTML。已清除作品的內容會在下次匯出時一併移除，刪除紀錄保留。

### 10.2 還原順序

D1 的還原會[直接覆寫資料庫](https://developers.cloudflare.com/d1/reference/time-travel/)，也可能讓已刪作品重新出現，所以必須依序執行：

1. 兩個 Worker 切換到維護模式，讀者收到 503，寫入停止。
2. 還原 D1，或建立空白資料庫。
3. 先把 D1 還沒寫出的撤回寫入 `journal/`，寫不進去就停止，否則較舊的公開紀錄會勝出。接著停用已撤銷的 token，再套用**全部刪除紀錄**。若無法取得完整清單就停止。
4. 重播缺少的版本紀錄，避免舊版本號被新內容重用。同一個版本號若在 D1 已有不同內容，保留 D1 的版本並列為衝突，**兩者的檔案不會混在一起**。同一件作品之後的版本屬於另一段歷史，也不加入。
5. 依每件作品最後一筆 `journal/sharing/` 紀錄設定可見範圍，匯入備份時也是較晚的修訂優先。沒有紀錄時維持 `private`。有版本衝突的作品只能縮小可見範圍，也不沿用紀錄中的分享金鑰，因為那些紀錄是為其他內容所做的決定。
6. 核對每個版本與草稿引用的檔案都存在，再抽查內容。
7. 從內部測試已刪作品為 404、固定版本可讀，最後解除維護模式。

匯入的紀錄要符合一般發布的規則，內容也必須和指紋相符。寫入本站的 `journal/` 之後才算完成，之前都標示為待補記。

維護期間，除了重建、管理 token、匯入，以及作者在管理介面停止分享，其他寫入一律關閉，與 token 的權限無關。匯出也會停止，否則還原到一半的資料會取代完整的備份。token 另外比對 `journal/revocations/`，因此還原到撤銷之前也不會讓舊 token 恢復。沒有重建時，`pnpm release` 拒絕重新開放。

**限制：** 直接在開放狀態下還原 D1 會繞過這個檢查。已停止分享的作品會重新公開，直到每小時的排程警告、作者重建為止，這段期間發布的內容也可能在重建後套用較舊的分享決定。舊 token 最多恢復一小時。要完全避免，每個版本都得記下當時的分享決定並逐一比對，以單一作者的規模來說不划算。

任何一筆紀錄無法讀取、內容與檔名不符，或列出後卻取不到時，重建會停止，並在管理介面與紀錄中指出是哪一筆，因為略過它可能讓已撤回的內容重新出現。

有刪除或分享變更尚未寫入 `journal/` 時，管理介面要持續警告，因為此時還原可能讓已撤回的內容重新出現。草稿不寫入 `journal/`，只能還原到 Time Travel 或最近一次匯出的狀態。

### 10.3 Schema 與程式更新

資料表變更採先新增、再切換、最後移除的順序，讓前一版 Worker 仍可運作。重播與匯出格式帶有 `schemaVersion`，遇到不認識的版本就停止寫入。

### 10.4 用量

假設每月新增 20 篇、每篇 3 版、每版 2 MB，每月閱讀 10,000 次，每次載入 30 個檔案。

| 項目         | 試算                         | 參考額度                                                                                     |
| ------------ | ---------------------------- | -------------------------------------------------------------------------------------------- |
| 一年累積成品 | 1.44 GB，未計原始碼與去重    | [R2 免費 10 GB](https://developers.cloudflare.com/r2/pricing/)                               |
| 讀者請求     | 每月約 30 萬次，另計更新檢查 | [Workers 付費方案含 1,000 萬次](https://developers.cloudflare.com/workers/platform/pricing/) |
| D1 讀取      | 每次約 3 列，每月約 90 萬列  | [付費方案含 250 億列](https://developers.cloudflare.com/d1/platform/pricing/)                |
| 讀者下載     | 每月約 20 GB                 | R2 不收傳出流量費                                                                            |

建議使用每月 5 美元起的 Workers 付費方案，主要原因是 30 天的 D1 還原期限。網域與異地備份另計。

更新檢查只在頁面顯示時執行。每位讀者停留 5 分鐘約增加 5 次請求，每月 10,000 次閱讀約增加 5 萬次。

已知的上限：公開清單最多列出 1,000 件，每次請求都查 D1。`versions.json` 回傳全部版本。讀者網址沒有另外限制流量，依靠 Cloudflare 內建的 DDoS 防護，需要時再加 WAF 規則。

監控作品與版本數、R2 容量、D1 查詢時間、5xx 比例、待補的 `journal`、上次備份時間與上次還原演練。

## 11. 測試

以下項目都有自動化測試。`pnpm check` 執行前兩組，`pnpm test:e2e` 執行瀏覽器測試。

**單元測試**

- 指紋不受檔案順序、時間與本機路徑影響
- 路徑穿越、大小寫碰撞、敏感檔案與超量輸入都被拒絕
- `validate` 能指出缺少的資源與外部網址

**API 整合測試，使用本機的 D1 與 R2 模擬環境**

- 兩個請求同時建立 v2，只有一個成功，失敗者不留下部分資料
- 過期、過大的預期版本與舊草稿修訂號都被拒絕
- 交易成功後中斷回應，重試得到相同版本
- SHA-256 不符的上傳被拒絕，且不寫入 `blobs`
- 清理與發布同時執行，不會出現缺檔版本
- 刪除後無法發布、保存草稿或重用 ID
- D1 還原到刪除之前，重播後作品仍為已刪除
- `journal/` 遺失的紀錄會被發現並重新寫入
- D1 變成空的，或少了版本、分享變更、刪除時，每日清理不刪除任何檔案
- 還原後重用的版本號不會覆寫舊紀錄，重建也不會混合兩個版本的檔案，同時匯入時也一樣
- 有版本衝突的作品不會因重建或匯入而開放給更多人，但仍會套用撤回
- 紀錄都已寫出，之後也沒有新決定時，還原後重建或匯入的結果與還原前相同。還原點若有當時還沒寫出的停止分享，會以它為準，作品變成 `private`
- 還原後、重建前的停止分享會排在所有舊紀錄之後，其他分享決定則等重建後重新設定
- 清理途中還原 D1 時，清理會停止，不刪除檔案
- 以隨機順序執行發布、分享、停止分享、匯入、清理，以及還原 D1 後重建。沒有同意過的內容不會公開，停止分享持續有效，D1 列出的版本都能讀取
- 網站關閉後沒有重建過時，`pnpm release` 拒絕重新開放
- 分享的回應遺失時 CLI 不自動重送，以免蓋過之後的停止分享
- 備份缺少檔案，或檔案清單與指紋不符時會重新下載，`--verify` 會核對每個檔案的內容
- 尚未寫出的撤回會在重建前寫入 `journal/`，不會輸給較舊的公開紀錄
- 有版本衝突的作品不會沿用其他內容的分享金鑰
- 停止分享後，舊金鑰不會因還原、重建或匯入而恢復
- 匯出時，被取代的分享設定與草稿會移開，中途停止也不會留下錯誤的組合。維護期間拒絕匯出
- 單一作品持續無法讀取時，其他作品仍會備份。整個服務無法使用時才停止
- 匯入的紀錄在寫入 `journal/` 前都是待補記，竄改過的紀錄會被拒絕
- 還原到撤銷之前，已撤銷的 token 在維護期間無法使用，重新開放後由每小時的排程停用
- 遺失的檔案會被發現，重新上傳後修復所有用到它的版本，之後重建也維持修復
- 一件作品損壞時，清除、匯出與匯入仍完成其他作品，並回報失敗
- 匯出期間刪除的作品不會隨備份回來，更新中的草稿不會混入舊檔案，重用的版本號會被發現
- D1 或 R2 暫時失效時回傳 503，CLI 會重試，下載中斷也一樣
- 停止分享後，已在快取中的檔案也立即回傳 404
- token 無法呼叫刪除，撤銷後立即失效，偽造的 Access JWT 被拒絕
- 第一次發布後為 `private`，後續發布不改變可見範圍
- `private` 作品的所有公開路徑都回傳與不存在作品相同的 404
- `link` 作品可用連結開啟，但不出現在公開清單
- 沒有 `share` 權限的 token 無法變更可見範圍
- 停止分享後固定版與共同連結立即失效，再次分享產生新金鑰，舊連結仍然無效
- `link` 作品只有 ID、金鑰錯誤或用了別件作品的金鑰，都回傳與不存在作品相同的 404
- 改版前的共同連結與固定版仍可開啟
- 還原到停止分享之前，重播後作品仍為 `private`
- 版本時間由伺服器產生，重試、分享、還原都不改變時間
- 過期、竄改或指向其他作品的預覽 token 都被拒絕
- 除有效的作者預覽外，任何公開路徑都無法取得草稿、`source` 或 `journal/`
- 作者做的檔案在網站的主機名稱上是 404，包含 `http://`，其他路徑仍需登入

**Playwright，使用兩個不同網域，執行 Chromium、Firefox、WebKit**

- 單檔 HTML 與靜態目錄可直接開啟，也可在外部網站的 iframe 中操作
- inline script、ES module、字型、圖片與相對路徑的 `fetch` 正常
- 外部連線被阻擋，作品無法讀取其他作品的儲存空間或操作父頁
- 管理介面無法被嵌入
- 發布 v2 後，開著的共同連結出現提示，按下更新才換成 v2，網址不變
- 重新整理或複製共同連結都顯示最新版，固定的 v1 不變
- 只保存草稿時不出現更新提示，分頁隱藏時不檢查
- 頁面開啟期間停止分享或刪除，外框移除內容並顯示說明
- 外框、新版提示與版本歷史都顯示版本和完整時間，不同時區換算正確
- 沒有 JavaScript 時顯示標明 UTC 的時間
- 作者可在管理介面預覽 `private` 作品與草稿，未登入者不能進入
- 刪除後重新整理，頁面與資源皆為 404，包含先前造訪過的瀏覽器
- 取消刪除沒有副作用，畫面過期時要求重新確認
- 窄螢幕、鍵盤操作與深色模式。介面沒有動畫，不需另外處理減少動態效果

Playwright 的 WebKit 不等同於 iPhone 上的 Safari，上線前另以實機檢查閱讀、嵌入與刪除。

## 12. 採用的預設值

以下是實作時採用的預設值。只有第一項在分享作品後就難以更改。

1. **網站使用 `ks.ericts.com`，作者做的 HTML 使用 `ksusercontent.ericts.com`。** 兩者不可合併成同一個主機名稱。
2. **刪除後保留 30 天**再清除私有檔案。
3. **異地備份**由 `keepstuff export` 產生，存放位置由作者決定。
4. **任何 HTTPS 網站都可嵌入**已分享的作品。若要限制網域，須增加允許清單。
5. **讀者只看到目前版本與時間**，完整歷史留在管理介面。已分享作品的固定版連結仍可開啟。
6. **不支援外部 CDN**，作品必須自帶資源，才能長期正常使用。
