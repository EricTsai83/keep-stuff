# KeepStuff 系統設計

> v0.6 · 2026-12-29 · 已部署到 `ks.ericts.com`。部署方式見[部署、備份與還原](operations.md)
>
> **Good AI answers deserve a link.** 讓一次有價值的 AI 對話，留下一份能獨立閱讀、嵌入、再編輯的互動網頁。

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

Eric 請 Codex 解釋 Next.js 圖片和字型的載入順序。Codex 做出一份可操作的網路瀑布圖。Eric 說「先保存」，AI 把它存成草稿。Eric 試過後請 AI 發布成 v1，此時仍只有 Eric 看得到。他在管理介面選擇 Link only，把**共同連結**分享給朋友，再把**固定版**嵌入部落格。

三個月後，Eric 換另一個 Agent，說「找出那篇教學，加上字型載入失敗的模擬」。Agent 找到作品，取回原始檔，修改、預覽，取得同意後發布 v2。朋友正開著的頁面會提示有新版，之後打開同一個連結也會看到 v2，原文章仍重現 v1。若 Eric 在管理介面刪除這篇教學，兩種連結都停止供應，其他作品不受影響。

**成功標準：** 關掉 AI、CLI 和作者的電腦後，讀者仍能使用教學。作者換機、換模型或換託管商後，仍能取回全部檔案並繼續編輯。

| 狀態       | 範圍                                                                                                                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 已確認     | 單一 HTML 或完整目錄、一個指令發布、直接閱讀、第三方 iframe、不變的共同連結與固定版本、開啟中的頁面提示更新、發布後預設只有自己可見、可用連結分享或完全公開、版本附上時間、AI 查找和更新、管理介面刪除。採用 D1 與 R2。第一版要能長期使用。以 Playwright 驗證瀏覽器行為。 |
| 實作時採用 | `save` 與 `publish` 分開、遠端管理介面、Google 登入、刪除後的保留期限、每日異地備份。                                                                                                                                                                          |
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
    A["作者與 AI Agent"] -->|"CLI + token"| P["API Worker：唯一能寫入"]
    U["作者的瀏覽器"] -->|"Google 登入"| W["網站 Worker：畫面，沒有資料"]
    U -->|"/admin/api：同一個登入"| P
    W -->|"確認登入"| P
    P -->|"作品、版本、草稿"| D[("D1")]
    P -->|"檔案、重建紀錄"| R[("R2 私有 bucket")]
    V["讀者、AI"] -->|"ks：共同連結、公開清單"| W
    W -->|"公開作品的資料，JSON"| C["內容 Worker：只能讀取"]
    V -->|"ksusercontent：固定版、嵌入"| C
    C -->|"查狀態與檔案位置"| D
    C -->|"讀檔"| R
    P -->|"每日匯出"| B["Cloudflare 以外的備份"]
```

| 元件        | 職責與限制                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent Skill | 教 Agent 產生語意化 HTML、預覽、查詢既有作品和呼叫 CLI。使用者只說「保存」時不可發布。                                                                              |
| CLI         | Node.js + TypeScript。驗證檔案、計算指紋、上傳、本機預覽、匯出。不直接存取 D1 或 R2。                                                                               |
| 網站 Worker | 以 [TanStack Start](https://tanstack.com/start) 提供 `ks` 的畫面。沒有 D1 與 R2。管理介面由瀏覽器直接呼叫 API；共同連結與公開清單的資料，則由網站以 service binding 向內容 Worker 取得。 |
| API Worker  | 唯一的寫入入口。所有版本、權限和刪除規則都在這裡，CLI 與管理介面共用同一套函式。另以排程執行補記與清理，並拍攝清單的縮圖。部署名稱是 `keepstuff-manage`。                              |
| 內容 Worker | 提供作品檔案，以及共同連結與公開清單的資料（JSON）。畫面由網站產生，這裡只有打不開時的訊息頁。只接受 `GET` 與 `HEAD`，不含任何寫入路由，也不讀取 Cookie。依主機名稱決定有哪些路徑。                                       |
| D1          | 作品目前狀態的唯一依據。建立時以 [`apac`](https://developers.cloudflare.com/d1/configuration/data-location/) 作為位置提示。                                         |
| R2          | 不可變的檔案，以及可重建 D1 的紀錄。bucket 維持[預設的非公開狀態](https://developers.cloudflare.com/r2/buckets/public-buckets/)，讀者只能經由內容 Worker 取得檔案。 |

D1 與 R2 的連結沒有唯讀選項，因此內容 Worker 的唯讀由程式保證，不是由平台強制。

**分成三個 Worker 的理由：**

- **權限不同。** 只有 API Worker 能寫入。讀者碰得到的畫面與作品，背後都是不能寫入的 Worker。網站的相依套件最多、更新最頻繁，所以連讀取資料的權限都沒有。
- **信任程度不同。** 作者做的 HTML 只從內容 Worker 送出，不和登入後的頁面共用程式。
- **不會一起壞。** `/api/*` 與 `/admin/api/*` 用 [Routes](https://developers.cloudflare.com/workers/configuration/routing/routes/) 直接連到 API Worker，不經過網站。網站壞了，CLI 仍能查詢、保存和發布，嵌在別處的固定版也照常顯示。但共同連結要等網站恢復，而發布已分享的作品時，CLI 確認不了讀者看到的內容，會回報 `VERIFY_FAILED`，此時新版已經發布。API 壞了，讀者仍看得到作品。

**API 自己檢查每個請求的身分，不因為請求來自網站就放行。** 網站在送出管理介面前也會問一次 API，沒登入的人連空的管理介面都拿不到，但資料的安全不靠這一步。

三個 Worker 依「內容、API、網站」的順序部署。API 部署完、網站還沒換的期間，瀏覽器裡可能還開著舊的網站，因此 API 與內容 Worker 的變更都要和前一版網站相容。

CLI、API Worker 與內容 Worker 都以 [Effect](https://effect.website) 撰寫，錯誤、重試與並行都用同一種方式表達。API 的路徑、輸入、回應與權限只在 `packages/core/src/api.ts` 定義一次：API Worker 依它實作，CLI 的用戶端由它產生。其中 `effect/http-api`、`effect/cli` 與 `effect/sql` 仍標示為 unstable，小版本也可能改變用法，因此所有 Effect 套件固定在同一個確切版本，升級時一起更新並跑完全部測試。管理介面只用 React 與 [shadcn/ui](https://ui.shadcn.com)（Base UI 版本），不載入 Effect。共同連結、公開清單與管理介面共用同一套元件。`packages/theme` 是三者與內容 Worker 的訊息頁共用的部分：顏色、字型、標誌，以及深淺色模式。介面目前只有英文。

系統使用**兩個不同的主機名稱**：

| 主機名稱                   | 內容                                                          |
| -------------------------- | ------------------------------------------------------------- |
| `ks.ericts.com`            | KeepStuff 自己的頁面：首頁、管理介面、API、共同連結外框、公開清單 |
| `ksusercontent.ericts.com` | 作者做的 HTML：固定版、作者預覽。讀者通常只在 iframe 裡載入它 |

**作者做的檔案在 `ks.ericts.com` 上一律是 404，用 `http://` 開啟也一樣。** 內容 Worker 只認得這兩個完整的來源，其他位址都是 404。`http://` 的頁面與 API 一律轉到 `https://`，`ks` 另外回傳 HSTS。`/_keepstuff/` 的樣式與程式由 Cloudflare 直接送出，不經過 Worker，因此不轉址。共同連結外框和管理介面同源，因此外框只能執行 KeepStuff 自己的程式，見 9.2 節。作品的隔離來自沙箱與獨立主機名稱，日後開放其他人發布時，再把作品移到分開註冊的網域。三個 Worker 都關閉 [`workers.dev`](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) 與[預覽網址](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/)，避免有人繞過正式網域的登入與設定。

SQL 集中在單一資料存取模組。第一版不另外建立多供應商抽象層。

## 4. 資料模型

### 4.1 規則

- **作品 ID** 是 CLI 在建立作品時產生的 16 碼隨機字元（80 位元），不含作品名稱，因此同名作品不會混在一起。建立後不可更改，刪除後不可重用。ID 只說明是哪一份作品，**不是權限**，讓讀者看到也沒關係。以前自行命名的 ID 繼續有效，格式為 `[a-z0-9]+(-[a-z0-9]+)*`，最長 64 字元。
- **可見範圍**分成 `private`、`link`、`public`，預設為 `private`。發布不會改變可見範圍。
- **分享金鑰**是另一組 16 碼隨機字元，和 ID 無關。以連結分享的作品要有金鑰才能開啟，`public` 作品只需要 ID。從 `private` 改為分享時產生，改回 `private` 就作廢，下次分享產生新的。`link` 和 `public` 互換時保留。
- **版本**由 1 開始遞增，發布後內容不可修改。改標題或摘要也會產生新版。
- **標籤**屬於作品，用來找到它，不是頁面的內容。發布時以新版本的標籤為準，之後在管理介面修改不產生新版，不通知讀者，也不改變作品在清單中的位置。作者沒有另外選標籤就發布，以及還原舊版時，新版本採用作品當時的標籤，見 7.1 節。每個版本仍記下發布時的標籤，之後不變。尚未發布的作品，標籤就是草稿的標籤。
- **草稿**每件作品只有一份，保存時檢查修訂號，避免 Agent 互相覆蓋。
- **檔案**分成 `site`（公開成品）和 `source`（選填的可編輯原始碼）。`source` 永遠不經內容 Worker 提供。
- **入口**一律是最上層的 `index.html`。單一 HTML 檔上傳時會改用這個檔名。
- **指紋**由排序後的檔案種類、路徑、SHA-256，以及標題、摘要、標籤計算，不含時間與本機路徑。
- **版本時間**是該版發布成功的時間，由 API Worker 產生，不採用作者電腦的時鐘。之後不可修改，重試也回傳原本的時間。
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
| `guests`、`guest_files`     | 其他使用者與他們上傳過的檔案，見 9.5 節      |
| `thumbnails`                | 每件作品的縮圖：拍的是哪一版、在 R2 的位置，以及上次嘗試。可以隨時重拍，所以不寫入 `journal/`，也不在備份內 |
| `system_state`              | 上次異地備份、排程、重建與清理的狀態，以及最近一次標籤改名的記號 |

| 欄位                                                   | 用途                                                                                         |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `items.latest_version`                                 | 0 表示只有草稿、尚未發布。已分享的作品只要更新這個欄位，讀者就會看到新版，沒有另外的部署狀態 |
| `items.public_id`                                      | 分享金鑰，`private` 時為空值。欄位名稱沿用舊版，分享紀錄中稱為 `publicId`                    |
| `items.visibility`                                     | 誰看得到這件作品，見 5.2 節                                                                  |
| `items.sharing_revision`、`sharing_journaled`          | 分享設定的修訂號，以及已寫入重建紀錄的修訂號。兩者不同代表尚待補記                           |
| `items.tags`、`tags_version`                           | 作者在管理介面改過的標籤，以及當時的最新版號。`tags_version` 不是最新版時不採用，改用最新版本的標籤 |
| `items.tags_changed_at`、`tags_journaled_at`           | 標籤的修改時間，以及已寫入重建紀錄的那一次。兩者不同代表尚待補記                             |
| `drafts.changes_tags`                                  | 0 代表草稿的標籤不是作者選的，發布時採用作品當時的標籤                                       |
| `versions.is_restored`                                 | 1 代表舊版再次發布，不論標籤，不代表當時的草稿已經發布                                                 |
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
guest-blobs/{sha256}/{uploadId}    # 只有擁有者以外的人才有的檔案，見 9.5 節
thumbnails/{id}/{uuid}.webp        # 清單的縮圖，每張圖使用新的位置
journal/versions/{id}/{n}.json     # 該版的完整紀錄、時間與檔案位置
journal/tags/{id}.json             # 最後一次修改的標籤，以及是對哪一版所做的修改
journal/sharing/{id}/{rev}.json    # 每次變更後的可見範圍與分享金鑰
journal/deletions/{id}.json        # 刪除紀錄，永久保留
journal/revocations/{token}.json   # 已撤銷 token 的識別碼，不含 token
```

`journal/` 讓已發布版本、標籤、可見範圍、刪除與 token 撤銷能在 D1 遺失或還原後重建。內容相同的檔案只存一份。

**版本紀錄不會被另一個版本覆寫。** D1 還原後若還沒重建就發布，版本號會重複使用。此時 `journal/` 裡的紀錄是舊版本僅存的線索，所以保留它，並把新版本標示為待補記，直到有人處理。分享紀錄同樣不覆寫：還原後還沒重建時，停止分享會排在所有舊紀錄之後，其他決定則不寫入，重建後以 `journal/` 為準，要分享須重新設定。前一次變更還沒寫入時，除了停止分享，其他變更都要等，包括從 `public` 改為 `link`，並回傳 `UNAVAILABLE`，否則連續兩次變更會蓋過 D1 已經忘記的停止分享，讓舊連結恢復。

**標籤只保留最後一次修改**，先看版本號再看修改時間，較舊的不會蓋過較新的，而是標示為待補記。該版的版本紀錄寫入後才寫標籤，否則重建時沒有可以套用的版本，先前的標籤也已被取代。紀錄附上該版的指紋，因此版本號重複使用時，不會套用到其他內容。所屬版本的紀錄已不存在時，這筆標籤紀錄不再有意義，可以覆寫。沒有寫入紀錄就遺失 D1 時，會回到該版發布時的標籤。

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
| `ksusercontent` | `/calm/…`、`/still/…`                     | 上面兩種作品網址，用在清單旁的預覽與拍攝縮圖，見 9.2 節    | 相同            |
| `ksusercontent` | `/t/{ID}/{uuid}.webp`                     | 公開清單的縮圖，只有 `public` 作品才有                     | `no-cache`      |

兩個主機名稱的路徑不重疊。例如固定版的路徑在 `ks` 上是 404，共同連結的路徑在 `ksusercontent` 上也是 404。固定版的資料夾網址保留結尾斜線，讓相對路徑正確。作品根目錄的 `manifest.json` 是保留檔名，驗證時會拒絕同名檔案。

**ID 與金鑰分開**，所以 ID 可以一直不變，收回權限時只要換掉金鑰。日後若開放指定的人登入觀看，同一個網址可以對登入的人看身分、對其他人看金鑰，不必再換格式。

**固定版把金鑰放在路徑**，因為作品載入 `./main.js` 這類相對路徑時，瀏覽器不會帶上 `?sk=`。

**舊連結**（`/a/{名稱}-{隨機字元}/`）繼續有效，會轉址到同一作品目前的網址。舊的固定版網址不變。

缺少金鑰、金鑰錯誤和作品不存在，都回傳相同的 404，並提示向分享的人索取完整連結。

### 5.1 共同連結

共同連結是 KeepStuff 提供的外框頁，以 iframe 顯示最新的固定版。**不轉址到固定版**，否則讀者重新整理、加入書籤或複製網址列後，就會停在舊版。最新版也不直接從這個路徑提供檔案，避免舊 HTML 載入新版資源。

1. 伺服器產生外框時直接填入最新版的 iframe、標題、摘要、**版本與時間**，以及固定版連結。不執行 JavaScript 的讀者和 AI 仍能找到內容。
2. 頁面顯示期間每 60 秒讀取一次 `versions.json`，切回分頁時也立即檢查。隱藏時停止檢查。
3. 發現新版時，標題旁的日期換成 v3 is out 與更新按鈕，頁面不會移動。**不自動重新載入**，避免打斷閱讀或清除互動狀態。
4. 按下更新後替換 iframe 與外框上的版本時間，網址不變。
5. 檢查得到 404 時移除 iframe 並顯示這一頁已無法開啟。得到 503 或斷線時保留目前內容，延長間隔後重試。

保存草稿不會觸發提示，只有發布才會。外框會把網址中的 `#段落` 傳給 iframe。所以 iframe 先放在 `<template>` 裡，由寫在網頁開頭的一小段程式（`apps/web/src/first.js`）加上段落後才放進頁面，作品只載入一次。停用 JavaScript 時，則使用 `<noscript>` 裡的 iframe，仍能閱讀作品，但不會跳到指定段落。事後重新載入的話，讀者剛輸入的內容會不見。沒有開著頁面的讀者，要到下次打開才會看到新版，第一版不主動通知。

**作者在管理介面按 Open 打開已分享的作品，看到的就是這一頁**。它開在新分頁，管理介面和預覽裡做到一半的事都留在原處；手機上則在同一個分頁，按上一頁就能回來。因此網址列上的網址可以直接複製給別人。還沒分享的作品、草稿與舊版本則由管理介面自己顯示，網址是 `/library/{ID}/read`，加上 `?version=2` 或 `?version=draft` 指定版本。登入過管理介面的瀏覽器會多顯示 Manage 連結，通往管理頁 `/library/{ID}`。這只依據瀏覽器裡的一個記號決定是否顯示，開啟後仍需登入。

### 5.2 可見範圍

發布與分享是兩個動作。發布建立新版本，分享決定誰能看到。

| 設定                           | 誰看得到                   | 適合                   |
| ------------------------------ | -------------------------- | ---------------------- |
| **Private** `private`（預設）  | 登入管理介面的作者         | 剛做好、還在確認的內容 |
| **Link only** `link`           | 拿到連結的任何人，不需登入 | 給特定對象參考的文件   |
| **Public** `public`            | 任何人，並出現在公開清單   | 教學與公開文章         |

- **分享後，之後發布的版本會立即出現在同一個共同連結。** 還不想讓讀者看到的修改應使用 `save`。
- 改回 `private` 後，共同連結、所有固定版本與既有的 iframe 都回傳 404，原有金鑰失效。再次用連結分享會產生新金鑰，請重新傳送連結並更新嵌入。再次公開時，任何人都能用原本的公開網址開啟作品。
- 從 `public` 改為 `link` 後，不含金鑰的網址與嵌入都會失效，拿到新連結的人才能開啟。從 `link` 改為 `public` 時，原連結仍有效。
- **`link` 不等於私密。** 連結可以被轉傳，不應用於機密內容。限定特定人觀看需要讀者登入，屬於延後項目。
- `link` 作品回傳 `X-Robots-Tag: noindex`。這只是請搜尋引擎不要收錄，不是存取限制。
- 分享後，拿到共同連結的人也能開啟同一作品的其他固定版本。第一次分享前若已有多個版本，確認畫面要列出這些版本。

### 5.3 版本與時間

版本號說明先後順序，時間說明內容有多新，因此兩者一起顯示。只有新版提示例外，它取代日期，位置只夠寫版本。

| 位置                                  | 顯示內容                                 |
| ------------------------------------- | ---------------------------------------- |
| 共同連結外框                          | `v2 · Published Dec 28, 15:30`           |
| 新版提示                              | 新版的版本，換過去後顯示時間             |
| 管理介面的版本歷史                    | 每一版的版本、時間、標題，並標示目前版本 |
| 管理介面的草稿                        | 最後保存時間，並與最新版的時間區分       |
| 公開清單與作品清單                    | 最新版的時間                             |
| CLI、`versions.json`、`manifest.json` | `publishedAt`，使用 UTC                  |

外框以 `<time datetime="…">` 保存 UTC 時間，再由瀏覽器轉成讀者的當地時間。沒有 JavaScript 時顯示 UTC 並標明時區。當天與前一天顯示 Today 與 Yesterday，其他顯示日期，跨年時加上年份。滑鼠移到時間上會顯示完整日期。

固定版連結直接顯示作品本身，不加外框，因此時間由 `manifest.json` 提供。變更可見範圍不會改變版本時間。把 v1 的內容重新發布成 v3 時，v3 使用新的發布時間。

### 5.4 作者預覽

`ksusercontent.ericts.com` 不處理登入。作者從管理介面查看 `private` 作品或草稿時，API Worker 產生 1 小時有效的簽章網址 `/p/{token}/`，放入沙箱 iframe。

- Token 以 API 與內容 Worker 共用的密鑰簽章，內容包含作品、版本或草稿修訂號，以及到期時間。只能讀取 `site` 檔案。
- 內容 Worker 仍要查 D1 確認作品未刪除，並套用與正式頁面相同的 CSP 和 `noindex`。
- 臨時網址不可作為分享連結。管理介面在到期前重新產生。已經顯示的頁面不會自動重新載入，由作者決定何時換成新網址，否則讀到一半的位置和填到一半的內容會不見。有新版本或新草稿時也一樣先詢問，不論是單獨開啟的頁面，還是清單旁的預覽。提示放在原本就有的那一列，取代日期，所以頁面不會移動。
- 草稿只保留最新的檔案，所以舊草稿的網址會失效。這時錯誤頁說明草稿已被取代，並通知管理介面重新查詢，Update 按鈕隨即出現。只有持有有效 token 的人看得到這個原因。

### 5.5 讀取流程

內容 Worker 用一個 D1 查詢同時確認「作品為 `public`，或作品為 `link` 且金鑰相符、作品未刪除、版本存在、檔案存在」，再從 R2 串流回傳。`ETag` 使用檔案的 SHA-256。`no-cache` 允許瀏覽器保存副本，但每次使用前都要重新確認，因此內容未變時回 304，停止分享或刪除後回 404。

**回應不放進邊緣快取**，換取停止分享與刪除後立即生效。內容 Worker 只快取 1 MB 以下檔案的**位元組**，省去重複讀取 R2：

- 每次請求仍先查 D1，通過後才讀快取，因此停止分享與刪除一樣立即生效。
- 以 SHA-256 為鍵，內容不會過期，也不含「誰能看」的資訊。只有內容 Worker 的程式讀得到。
- 最多保留 24 小時。作品清除後，位元組可能在快取中多留一天，但沒有網址能取得。
- 快取失效時直接讀 R2，不影響讀者。

**網站為所有人產生的頁面只產生一次。** 首頁、登入頁、隱私權頁、公開清單和共同連結的外框對每個人都一樣，但產生一次要的 CPU 常超過免費方案的上限，所以存進 [Workers Cache](https://developers.cloudflare.com/workers/cache/)：

- **每次仍先確認。** 頁面標為 `no-cache`，所以 Cloudflare 送出前都會問網站 Worker。它查詢產生頁面用的資料，和網站版本一起算成 `ETag`，相同就回 304，不同才重新產生。因此停止分享或刪除後立即回 404。
- **身分在快取之外檢查。** 採用 Cloudflare 建議的[分工](https://developers.cloudflare.com/workers/cache/examples/)：對外的入口不快取，負責把已登入的人從首頁帶到後台；只有內部的 `PublicPages` 快取，而且收不到 Cookie。
- **只有公開的頁面會留在 Cloudflare。** 以連結分享的外框標為 `private`，登入後的畫面不經過這個入口。作品停止公開後，它的標題與摘要可能在快取中多留一陣子，但沒有網址能取得。
- **部署新版網站後從頭開始**，因為快取依 Worker 版本分開。

| 情況                                               | 回應                                                           |
| -------------------------------------------------- | -------------------------------------------------------------- |
| 作品、版本或檔案不存在、尚未分享、停止分享或已刪除 | 相同的 404 頁面，不透露原因。作者預覽的網址例外，見 5.4         |
| D1 或 R2 暫時失效                                  | 503 加 `Retry-After`，不可誤報為 404，也不可略過權限與刪除檢查 |

### 5.6 首頁與後台

`ks.ericts.com` 是首頁，說明 KeepStuff 是什麼、怎麼用、怎麼自己架。後台從 `/library` 開始，打開就是作品清單。已登入的人（包括試用者）開啟首頁會直接轉到後台，登出後才看得到首頁。登出時，同一個瀏覽器裡其他開著的後台頁面也會清空，要重新登入才看得到。只是登入過期則不清空，因為沒有人要離開。

- 兩者是不同的網址，因為公開頁面和管理介面使用不同的安全標頭與載入方式。
- 後台的畫面由瀏覽器產生，所以伺服器先送出載入畫面。超過 8 秒還沒好，就提示檢查連線，並提供重新載入的連結。提示只靠樣式出現，因此程式載入失敗時也看得到。React 接手時會換上另一個載入畫面，但時間接著算，所以提示出現後會一直留到畫面好了為止。
- 整頁只問 API 兩件事：現在能不能試用，以及帶著 Cookie 或 Access 身分的人是不是已經登入。問不到時就不顯示試用按鈕、也不轉址，所以其他服務停擺時照常顯示。
- 首頁的外觀與後台一致：同樣的選單列、細線、按鈕與深淺色，也能切換主題。右邊是一個示範用的對話視窗，有收下、分享、更新、找回四個情境，會輪流播放，直到有人自己選一個。裡面的句子都對真的 agent 試過；改動時請再試一次，並且不要載入圖片。登入頁旁的作品牆是固定的圖片，放在 `apps/web/src/wall`。
- 共同連結與公開清單左上角的標誌都通往這裡。
- `/privacy` 說明會存哪些個人資料。它不問其他 Worker，所以服務停擺時也看得到。首頁、登入頁與右上角的帳號選單都連過去。每個自架的網站都有這一頁，所以不寫任何一位擁有者的資料。
- 後台右上角依序是 Inbox、深淺色與帳號。急的事（維護中、缺檔案、資料庫較舊）直接顯示在每一頁；可以等的事（沒有備份、每小時的排程停了、清理失敗）放在 Inbox。有新通知時圖示上有一個點，打開過就消失，即使還沒處理。通知留在裡面，直到問題解決；再發生時才又出現點。讀過哪些只記在那個瀏覽器。試用者沒有 Inbox，因為內容都和整個網站有關。
- 首頁的 Sign in 連到 `/library`，登入後回到那裡。在登入過管理介面的瀏覽器裡，公開清單的 About 會換成 Library。
- 貼在聊天或社群時的預覽圖是 `packages/theme` 的 `preview.png`，首頁與公開清單共用。作品頁只有自己的標題與摘要。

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
keepstuff skill default                               # 選擇 Agent 是否預設使用 KeepStuff
keepstuff skill uninstall                             # 移除 Skill 與加進 Agent 設定的說明
```

- **不帶 `--id` 就是新作品**，CLI 產生 ID，所以新作品不可能存進既有的作品。帶 `--id` 時作品必須存在，並要說明取代的是哪一個版本或修訂。
- `save` 更新草稿，不產生版本。`publish` 建立版本，但不改變可見範圍。`share` 才會變更誰看得到。
- 作品已分享時，`publish` 會讓讀者立即看到新版。CLI 要先顯示目前的可見範圍，Agent 必須取得使用者同意。
- `share` 必須由使用者明確要求，並使用具有 `share` 權限的 token。新 token 預設不含此權限，作者可以只在管理介面分享。
- `publish --draft` 發布 CLI 剛讀到的那份草稿。若期間草稿已被更新，回傳衝突。發布後草稿仍保留，內容與最新版相同時顯示為「無未發布修改」。草稿保存後若發布了新的內容，也視為已被取代。還原舊版不算新的內容，所以草稿照樣顯示。匯入備份時草稿保留原本的保存時間，判斷結果才會和原來一樣。
- `private` 作品的 `shareUrl` 與 `versionUrl` 為 `null`，Agent 改為提供 `manageUrl`。分享後預設回報 `shareUrl`。使用者要引用或嵌入特定內容時，才提供 `versionUrl`。
- `get` 預設取最新發布版，並回報基準版本與修訂號。目標目錄非空時拒絕覆寫。
- `preview` 在本機以和正式環境相同的安全標頭顯示作品。網址含有每次啟動都不同的隨機碼，因為瀏覽器裡開著的其他網站也連得到這台電腦，不能讓它們讀到還沒發布的作品。管理介面可預覽任一版本與目前草稿。
- 不代為執行專案的安裝或建置指令。框架專案先由作者或 Agent 建置，再把成品作為輸入。
- `--json` 的結果寫到 stdout，進度寫到 stderr，失敗時回傳非零退出碼。輸出不含憑證。
- Skill 編譯在 CLI 裡，兩者一起更新。安裝的檔案由 CLI 管理，更新時直接取代。CLI 偵測 Claude Code 與 Codex，並記住另外指定的資料夾，一次更新全部。不做成 plugin，因為 plugin 與 CLI 分開更新，版本會對不上。過期時只提醒，由使用者決定何時更新。
- Agent 每次對話只先看到 Skill 的簡介，內建的 artifact 或 Sites 卻有完整說明，所以使用者沒說「KeepStuff」時常選錯。`skill default` 因此在全域的 `CLAUDE.md` 與 `AGENTS.md` 加上一段說明。說明裡寫明「artifact」也是指 KeepStuff，只有說「Claude artifact」時才用 Claude 內建的。少了這一句，說「做一個 artifact」大約一半會做成 Claude 的。改這段文字時，請用真的 agent 再試一次。這些檔案屬於使用者：CLI 先顯示內容與每個檔案的改變，取得同意才寫入，游標預設停在不更改。確認期間檔案有變就全部不寫。CLI 只更改 `<!-- keepstuff:start -->` 與 `<!-- keepstuff:end -->` 之間的文字，更新 CLI 時也不會改寫它。
- `CLAUDE.md` 用 `@` 匯入 Codex 的 `AGENTS.md`，或是連到它的連結時，只寫進 `AGENTS.md` 一次。Codex 有 `AGENTS.override.md` 時只讀它，所以寫進那裡。
- CLI 發布到 npm，與網站分開更新。`/api/v1` 因此只做相容的改變，並且先部署網站，再發布 CLI。依賴全部打包進單一檔案，安裝時不會帶入其他 package。規則見[發布 CLI](releasing.md)。
- **CLI 與 token API 不提供刪除功能。**

已用連結分享的作品發布 v2 後，回傳以下資訊：

```json
{
  "ok": true,
  "id": "7k2m9x4qpt3vhd8w",
  "version": 2,
  "publishedAt": "2026-12-28T07:30:00Z",
  "visibility": "link",
  "manageUrl": "https://ks.ericts.com/library/7k2m9x4qpt3vhd8w",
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
| `POST /api/v1/restore/records`                                  | 匯入一筆版本、標籤或刪除紀錄，限維護模式 | `restore`                       |
| `POST /api/v1/restore/withdrawals`                              | 匯入版本或草稿前確認已停止分享   | `restore`                       |
| `PUT /admin/api/items/{id}/sharing`                             | 變更可見範圍                           | 管理介面登入                    |
| `POST /admin/api/items/{id}/versions/{n}/restore`               | 把舊版內容重新發布成新版，回傳新的作品狀態 | 只限管理介面登入                |
| `PUT /admin/api/items/{id}/tags`                                | 修改標籤，不產生新版，回傳新的作品狀態 | 只限管理介面登入                |
| `POST /admin/api/tags/rename`、`.../rename/undo`                 | 把所有作品的一個標籤改名或併入另一個，以及復原 | 只限管理介面登入                |
| `POST /admin/api/items/{id}/previews`                           | 產生臨時預覽網址                       | 只限管理介面登入                |
| `DELETE /admin/api/items/{id}`                                  | 刪除作品                               | 只限管理介面登入                |
| `POST`、`DELETE /admin/api/tokens`                              | 建立、撤銷 token                       | 只限管理介面登入                |
| `POST /api/auth/google`、`GET /api/auth/callback/google`        | 開始 Google 登入，以及從 Google 返回   | 公開，只接受 9.5 節列出的人     |
| `GET /api/auth/trial`                                           | 現在能不能開始試用                     | 公開                            |
| `GET`、`PUT /admin/api/trials`、`POST /admin/api/trials/end`    | 查看、開關與結束試用                   | 只限擁有者登入                  |
| `POST /api/auth/sign-out`                                       | 登出                                   | 只接受網站送出的請求            |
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

第一版搜尋標題、摘要、標籤和 ID。管理介面另外可以找可見範圍與草稿，公開清單則不找 ID。Skill 要求摘要寫出主題、互動方式與關鍵概念，方便日後用模糊描述找回。網站與 API 用同一段程式比對，因為 SQLite 只會轉換英文字母的大小寫，找不到 `Über` 這類標題。搜尋只比對文字，因此 Skill 也規定如何確認作品：只有一件符合時先說出標題與版本，有多件時請使用者選擇，找不到時不可改為發布新作品。

## 7. 發布、衝突與復原

### 7.1 發布流程

1. **本機驗證。** CLI 檢查檔案、相對資源與限制，計算指紋。
2. **上傳檔案。** 詢問缺少哪些檔案，只上傳新內容。API Worker 寫入 R2 時附上 SHA-256 供完整性檢查，成功後才寫入 `blobs`。
3. **辨識重試。** 若「預期版本 + 1」已存在且指紋相同，直接回傳原結果。作品已刪除時一律拒絕。
4. **提交交易。** 用一次 D1 [`batch()`](https://developers.cloudflare.com/d1/worker-api/d1-database/) 建立作品（若不存在）、版本、檔案清單，並更新 `latest_version`。任一步失敗就全部取消。**交易成功即為發布完成**，已分享的作品同時對讀者生效。
5. **寫入重建紀錄。** 將該版寫入 R2 的 `journal/`。失敗不影響發布，回傳 `journalPending: true`，由每小時的排程補上。
6. **確認結果。** `private` 作品由 API 讀回版本紀錄。已分享的作品從公開網址檢查固定版與共同連結，`public` 作品另外檢查清單。

**標籤的取捨。** CLI 沒有收到 `--tag` 時會送出它知道的標籤，所以伺服器不能只看內容，由 `changesTags` 說明作者是否選了標籤：

- `true` 或沒有說明時，以送出的標籤為準。舊版 CLI 不會說明，因此可能把標籤換回它知道的，更新 CLI 就不會。
- `false` 時，新版本採用作品當時的標籤。標籤若在發布的同時改變，伺服器重新讀取後再試，因此新版本不會帶著剛被拿掉的標籤。

草稿照樣記下這項說明，發布時才決定標籤。只換標籤的草稿也算尚未發布的修改。

修改標籤時帶上畫面顯示的舊標籤，若已改變則回傳 `VERSION_CONFLICT`。

**一次改所有作品的標籤。** 管理介面可以把一個標籤改名。新名稱已經有人用時，兩個標籤合併成一個：

- **範圍。** 包含還沒發布的草稿，否則舊名稱會在草稿發布時回來。草稿的修訂號加一，保存時間不變。已經處理完的草稿不會因此重新出現，但修訂號可能也會加一，依舊修訂號保存時要先重新取得。每個版本記下的標籤不變。
- **只有全部改好或完全沒改。** 所有作品在同一筆交易裡修改，做法見 7.2 節。交易先確認整個作品庫和讀取時一樣，不只是要修改的作品，否則剛加上舊名稱的作品會漏掉，新名稱剛被用掉時也會在沒有告知的情況下合併。不一樣時重新讀取後再試。寫入的回應遺失時，從同一筆交易寫進 `system_state` 的記號確認有沒有完成。
- **確認看到的就是會改的。** 請求帶上畫面列出的作品、其中對所有人顯示這個標籤的作品，以及是否為合併。任何一項已經不同時回傳 `VERSION_CONFLICT`，什麼都不改。一次最多 5000 件。
- **復原。** 合併後無法從資料看出哪些作品原本用哪個名稱，所以回應列出每件作品原本只有舊名稱，還是兩個都有，以及改名後的狀態，網站用它提供「Undo」。伺服器不保存這份清單，提示消失後就不能復原合併。改名時改到的標籤或草稿之後又有變動，或發布了新版的作品，無法判斷現在的標籤是什麼意思，所以整件保留不動，並回報有幾件。改名後才公開的作品也不動，否則會讓所有人看到原本沒公開過的名稱。
- **重建紀錄。** 請求中最多寫入 50 件，其餘由每小時的排程補上，每次最多 100 件，並回傳 `journalPending: true`。

這項功能只在管理介面提供，和修改單一作品的標籤一樣。CLI 用 token 登入，不能修改已發布作品的標籤。它也只給擁有者：其他人的作品很少，可以一件一件改，`system_state` 也不必記錄他們的操作。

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
  AND (:visibility = 'private' OR (visibility <> :visibility
         AND sharing_revision = :seen_revision AND visibility = :seen_visibility
         AND public_id IS :seen_key AND sharing_revision <= sharing_journaled
         AND latest_version > 0 AND latest_version = :expected));
```

- 分享時檢查最新版本，避免公開作者還沒看過的內容。**停止分享時省略其他檢查**，並將 `:new_key` 設為 `NULL`，讓撤回不會被新版本阻擋。作品已經是 `private` 時也照樣記下，因為 D1 還原後，`journal/` 裡可能仍是分享中。
- 早期直接公開的作品以 ID 作為 `public_id`。ID 不是秘密，所以下次變更可見範圍時換成真正的金鑰。
- 前一次變更還沒寫入 `journal/` 時，先寫入再處理停止分享以外的變更。寫不進去就回傳 `UNAVAILABLE`，原因見 4.3 節。
- 處理分享期間若又有新的決定，例如停止分享，就回傳 `VERSION_CONFLICT`，不蓋過它。比對時不能只看修訂號，因為 `journal/` 較新時，被捨棄的決定會讓出號碼，下一個決定可能同號。因此還要比對可見範圍與分享金鑰。分享完成後會再確認一次，若已被停止分享取代，同樣回傳 `VERSION_CONFLICT`。`journalPending` 為 `false` 時，`journal/` 的最後一筆就是這次的決定，被捨棄的決定會回報 `true`。這裡不用 `UNAVAILABLE`，因為它要求以相同參數重試，會把剛停止分享的作品再次公開。
- 管理介面分享時另外帶上作者看到的分享決定 `expectedSharing`，包含修訂號與可見範圍。確認視窗開著的期間若在別處改過分享，就算後來又停止分享、看起來和原來一樣，也回傳 `VERSION_CONFLICT`，讓作者看過現況再決定。
- 還原舊版同樣帶上 `expectedSharing`。確認視窗開著的期間若在別處公開，舊版會立刻被讀者看到，所以也先回傳 `VERSION_CONFLICT`。
- 管理介面直接用變更的回應更新畫面，不等後續查詢，斷線時也不會顯示舊狀態。回應的 `sharingRevision` 若比已知的舊，代表之後又有人改過分享，這時保留較新的決定並告訴作者。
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

這是唯一會銷毀檔案的工作，而「沒有用到」是由 D1 判斷，所以先確認 D1 可信：**`journal/` 裡只要有一筆 D1 不知道的紀錄，或同一個編號的內容與 D1 不同，就代表 D1 遺失或還原後還沒重建，當天不清除也不刪除任何東西**。每小時的排程也做同樣的核對，讓管理介面及早警告。D1 完全空白但 R2 還有檔案時也一樣。`journal/` 出現不認得的資料夾時同樣停止。版本以指紋比對，分享紀錄以可見範圍和金鑰比對，標籤以修改時間比對。遇到缺少標記的物件時，直接讀取內容核對，不改寫 R2。核對未完成前不清理檔案。草稿不寫入 `journal/`，因此 D1 只還原到較早時間時，之後保存的草稿不在這項保護內。

確認後，每日排程依序執行：

1. 清除刪除滿 30 天的作品（第 8 節）。一件失敗不影響其他作品，隔天重試。
2. 從 `blobs` 刪除建立超過 24 小時、且沒有版本或草稿引用的紀錄。
3. 同時逐頁讀取 R2 與 `blobs`：刪除建立超過 24 小時、但 `blobs` 沒有對應位置的檔案，並把 R2 已找不到的檔案標示為遺失。檔案不在 D1 記錄的位置、但 R2 有相同內容的另一份時，改用那一份。刪除前再確認 D1 記錄的那一份確實存在，否則保留。
4. 反向核對 `journal/`：D1 認為已寫入、但 R2 已找不到的紀錄改為待補記，由每小時的排程重新寫入。

每刪除一批之前，都會再確認 D1 沒有在清理途中被還原，否則立即停止。D1 自己的刪除，以及標示檔案遺失或找回，也以此為條件。

上傳不會刪除任何檔案。兩個相同的檔案同時上傳時，多出的一份由第 3 步清除，因為重建可能剛開始使用它。

縮圖另外由每小時的排程清理，不受上面的條件限制，因為隨時可以重拍：刪除沒有作品使用的圖，並讓檔案已遺失的圖重拍。

若清理和發布同時發生，外鍵會讓發布失敗並回傳 `MISSING_BLOB`，CLI 重新上傳即可。不會產生缺檔的公開版本。

## 8. 刪除

管理介面提供清單、搜尋、版本與草稿預覽、變更可見範圍、複製共同連結、附時間的版本歷史、還原舊版、刪除、token 管理和備份狀態。

1. 確認框顯示標題、ID、目前的可見範圍、版本數、是否有未發布草稿，並提醒外部連結與 iframe 將失效。
2. 送出時帶上畫面顯示的最新版本與草稿修訂號。若已改變則要求重新確認。
3. 更新 `deleted_at`。交易完成後，共同連結、所有版本、清單和資源立即停止供應，不需要重建網站。
4. 寫入 `journal/deletions/{id}.json`。失敗時管理介面顯示備份紀錄待完成，由排程重試。
5. 每次讀取都查詢 D1，因此公開網址會立即回傳 404，不必等待快取到期。

縮圖在一小時內由排程刪除，不保留。

**保留 30 天後清除。** 期間檔案只保留在私有儲存，供人工救援，第一版不提供復原按鈕。到期後刪除草稿、版本、檔案清單、`journal/versions/{id}/`、`journal/sharing/{id}/` 和 `journal/tags/{id}.json`，再由清理流程移除未被其他作品使用的檔案，最後記錄 `purged_at`。D1 的刪除紀錄與 `journal/deletions/` 永久保留。D1 的還原紀錄和異地備份依各自期限到期，因此介面不可宣稱刪除當下已永久抹除。期間內 D1 遺失並重建時，已刪除作品的版本也會加回，否則清理會提早移除檔案。版本號在 D1 已用於其他內容而無法加回時，在作品清除之前，每日清理不刪除任何未使用的檔案。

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

外框與公開清單是 KeepStuff 自己的程式，不套用 `sandbox`，只載入 `ks` 自己的腳本與樣式：

```text
default-src 'none'; script-src 'self' 'sha256-…'; style-src 'self'; font-src 'self'; img-src 'self';
connect-src 'self'; frame-src https://ksusercontent.ericts.com;
base-uri 'none'; form-action 'none'; frame-ancestors https:
```

內層 iframe 使用上方相同的 `sandbox` 屬性。作品是獨立來源，不能讀取或改寫外框。共同連結的外框不接受作品傳來的訊息，標題與摘要以純文字輸出。

**清單旁的預覽可以切換成手機寬度（390 px）。** 讀者常在手機上打開共同連結，而那裡也是把作品放在一樣寬的 iframe 裡。切換時只改變 iframe 的大小，作品不會重新載入。之後打開的作品也維持同樣的寬度，直到重新整理。它只模擬寬度，沒有觸控，也不會變成手機的瀏覽器。面板太窄、標題列放不下按鈕時不提供。

**捲動的地方沒有捲軸，還有內容的那一邊會淡出。** `fades.ts` 量出上下還有多少內容，`styles.css` 據此淡出。沒有 JavaScript 或開啟強制色彩時仍有捲軸。清單旁的面板只隱藏捲軸，不淡出，以免蓋住預覽裡的作品。預覽是另一個來源，它整頁的捲軸由 `/calm` 插入的程式隱藏。作品裡自己捲動的區塊不變，共同連結、固定版和單獨開啟的頁面也保留作品自己的捲軸。整個對話框只在很矮的視窗裡捲動，那時也保留捲軸。

**公開清單與作品清單的縮圖是預先拍好的圖片。** 還沒有圖時顯示圖示，不在清單裡載入作品本身：那會讓每件作品各自執行程式，手機的記憶體只容得下幾件，捲回去就得重新載入。

1. 保存草稿、發布或還原成功後，API Worker 送一則訊息到 [Queues](https://developers.cloudflare.com/queues/)，不等圖片拍好就回覆。草稿的訊息延後 5 分鐘，因為常常接著再存一次。
2. 同一個 Worker 收到訊息後，先確認那仍是最新的內容，再用 [Browser Run](https://developers.cloudflare.com/browser-run/) 開啟 5 分鐘有效的預覽網址，載入完成後等 3 秒，以 900 × 576 的視窗截圖，存成 WebP。
3. 失敗時最多再試 3 次。都失敗就先放棄，隔天再試。一直沒有圖不影響其他功能。
4. 每小時的排程補上漏掉的，每次最多 100 件，擁有者的優先。訊息每隔 15 秒送達一件，因為 Cloudflare 免費方案每 10 秒只能拍一張，一起送會大多被拒絕。功能上線前就有的作品也是這樣補齊。

每件作品只有一張圖，拍的是最新版，尚未發布時則是草稿。新圖拍好之前保留舊的。**草稿的圖不會出現在公開清單**，即使作品剛發布並公開、新圖還沒拍好。作品清單的圖要登入才能讀取；公開清單的圖每次都重新確認作品仍然公開，所以停止分享後立刻失效。截圖時會確認網頁有 `/still` 加上的 `inert`，所以不會把錯誤訊息或 Cloudflare 的驗證頁當成作品拍下來。圖片一律是淺色模式。

**清單旁的預覽不會搶走鍵盤焦點。** 作品載入時會搶走焦點，正在打字的人就會漏字，而外層擋不住，也不一定還得回去。所以清單旁的預覽，網址前面多一段 `/calm`：內容 Worker 在 HTML 的 `<head>` 開頭插入一小段程式，讓作品只能在自己已有焦點、或有人正在按它時移動焦點。拍縮圖用的是 `/still`，整頁一直是 `inert`。所有 iframe 和外層頁面共用同一份瀏覽紀錄，所以沒有人操作時，作品自己換頁只會取代目前那一筆，不會新增；否則按「上一頁」退的會是作品，不是管理介面。放在路徑而不是參數，作品自己的其他頁面也就一併適用，作品也不會讀到多出來的參數。其他位元組不變，所以排版和單獨開啟時相同，只差在沒有整頁的捲軸。這段程式也會在有人按下預覽時通知管理介面，因為有些作品（例如畫布）不會取得焦點。之後不論清單怎麼變，這件作品都會一直開著。只有當成頁面開啟的 HTML 會插入，作品自己用 `fetch()` 抓來組合的不會。開頭無法判斷的檔案（例如 UTF-16）整份照原樣送出。有三種情況擋不住：作品裡再嵌入的頁面；作品載入完成後自己設定 `location`，仍會多一筆瀏覽紀錄；以及清單旁的預覽自己前往某個欄位的名稱，不論在同一頁（`location.hash`）或自己的其他檔案。共同連結、固定版和單獨開啟的頁面都不插入。草稿已被取代時，錯誤頁會用 `replaced.js` 通知外層，因為外層分辨不出它和作品。

外框和管理介面同源，所以外框若能執行外來程式，就可能操作管理介面。因此外框不載入 `ks` 以外的腳本。TanStack Start 需要一小段啟動用的 inline script，所以 `script-src` 要指明哪些是網站自己寫的，只有它們能執行。給所有人的頁面會重複使用，因此列出每一段的雜湊值；登入後的頁面每次重新產生，使用每次都不同的 nonce。

### 9.3 支援的作品

| 類型                                           | 第一版                            |
| ---------------------------------------------- | --------------------------------- |
| 單檔 HTML，含 inline CSS 與 JS                 | 支援                              |
| 含 JS、圖片、字型、JSON 的靜態目錄             | 支援，使用相對路徑                |
| 外部 CDN、第三方 API、表單送出                 | 不支援，`validate` 會指出網址     |
| `localStorage`、Cookie、Service Worker、`eval` | 不支援，`validate` 盡可能提出警告 |

### 9.4 管理端

- **登入。** 擁有者用 Google 登入，由 [Better Auth](https://www.better-auth.com/) 在 API Worker 執行。網站前面沒有另一道關卡，所以每個請求都由 API Worker 自己判斷身分。
  - Better Auth 只開放三個動作：開始登入、從 Google 返回、登出。它的其他端點都是 404。
  - 每次登入都先檢查 Email 已驗證，而且是 `OWNER_EMAIL`、`guests` 裡的人或能開始試用的人，才寫入資料庫。之後每個請求也會再比對一次。
  - 向 Google 要求姓名、Email、頭像與帳號代號，不存 Google 的權杖。姓名只顯示給本人與擁有者，不會出現在作品裡。頭像只存 Google 的圖片網址，只在後台右上角顯示給本人。所以後台的安全標頭允許 `lh3.googleusercontent.com` 的圖片，登入頁與公開頁面則不允許。圖片載入失敗時顯示姓名的第一個字。兩者留給日後標示作者。它們每次登入都跟著 Google 更新，日後讓人自訂時，要存在另外的欄位，並以它們為預設值。
  - 登入狀態存在 D1，刪除後下一次請求就失效。Cookie 內的代碼有簽章，只拿到資料庫不能登入。Cookie 使用 `__Host-` 前綴，只屬於網站，作品的主機名稱收不到也不能覆寫。
  - 前往 Google 途中的狀態加密存在瀏覽器，所以陌生人按登入不會寫入資料庫。
  - 它的四個資料表由 Better Auth 自己讀寫，是「SQL 集中在 `packages/store`」的例外。以後升級或加外掛時不必改寫它的查詢。測試會確認資料表符合安裝的版本。
  - 程式在需要登入時才載入，CLI 與讀者的請求不受影響。
- **Cloudflare Access（選用）。** 自架的人也可以把 Access 擋在網站前面。API Worker 會[驗證 `Cf-Access-Jwt-Assertion`](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) 的簽章、`aud`、`iss` 與期限，和 Google 登入只要其中一個有效就放行。沒有設定時，這個標頭完全不算數。
- **Token。** `/api/v1/*` 使用隨機 token，D1 只存雜湊。每個 Agent 或裝置使用不同 token，可單獨撤銷。CLI 將 token 存在作業系統的憑證庫，CI 則使用秘密設定。
- **跨站請求。** 管理端的寫入要求檢查 `Origin` 並要求自訂標頭，不開放 CORS。
- **禁止嵌入。** 管理介面設定 `frame-ancestors 'none'`，作品預覽只透過 `ksusercontent.ericts.com` 的沙箱 iframe。
- **介面的程式是公開的。** 管理介面的 JavaScript 和樣式放在開放的 `/_keepstuff/assets/`，由 Cloudflare 直接送出並長期快取。裡面只有開源的程式，不能放任何秘密或資料。資料只來自要求登入的 API。
- **紀錄。** 每個寫入要求記錄操作、作品 ID、token 名稱、結果與耗時，不記錄內容、token、作者的姓名與 Email 或讀者身分。

### 9.5 其他使用者

擁有者可以讓別人用 Google 登入試用 24 小時，也可以把其中幾位留下來。設定方式與各項上限見[部署文件第 10 節](operations.md#10-開放試用選用)，數字集中在 `packages/core/src/limits.ts` 的 `TRIAL` 與 `MEMBER`。

所有人的資料在同一個資料庫，用身分分開。這樣留下一個人只要改一個欄位，不必搬資料。

| 身分     | workspace | `guests.role` | 期限 | 用量限制     | 分享、`journal/`、系統管理 |
| -------- | --------- | ------------- | ---- | ------------ | -------------------------- |
| 擁有者   | `default` | 不在這個表    | 沒有 | 沒有         | 有                         |
| 試用者   | 自己的    | `trial`       | 有   | 整段試用累計 | 沒有                       |
| 留下的人 | 自己的    | `member`      | 沒有 | 每天與總容量 | 沒有                       |

- **擁有者的工作只認 `default`。** `journal/`、重建、匯入、系統狀態、遺失檔案與每日清理都指名這個 workspace，不是「排除試用者」。以後多一種身分時，它也不會被當成擁有者。
- **試用的清理只認 `trial`。** 刪除的每個 SQL 都重新確認身分，所以清理途中改成 `member` 的人也不會被刪。`guests` 不接受 `default`，擁有者的資料不可能在名單裡。
- **刪除帳號就刪除一切。** `guests` 跟著 `user` 一起刪除，沒有主人的 workspace 再由每小時的清理刪除。
- **檔案分開放。** 擁有者的檔案在 `blobs/`，只有其他人才有的檔案在 `guest-blobs/`，兩邊的清理都不刪除另一個資料夾。相同的檔案只有一筆紀錄，擁有者也有時一律指向 `blobs/`。擁有者上傳一個只有試用者才有的檔案時會另存一份，不依賴隨時會消失的那一份。
- **檔案各自擁有。** 其他人要自己上傳過才能使用一個檔案，只知道 SHA-256 不行。最後一位有它的人離開時，`guest-blobs/` 裡的檔案立刻刪除。`member` 上傳後超過 24 小時沒有任何版本或草稿使用的檔案，也由每小時的清理刪除。
- **作品 ID 全站唯一。** 建立作品時，別人用過的 ID 會回覆不能使用，所以其他人能猜出某個 ID 存在。讀取時一律是 404，看不到內容，也看不出是誰的。
- **預設關閉，也預設拒絕。** 沒有請求限制（`TRIAL_RATE`）時，只有擁有者能進來。API 的每個端點都要在 `packages/core/src/api.ts` 標明可供其他人使用，沒標明的一律拒絕。分享、整批修改標籤、系統狀態、匯入、備份與試用管理都不開放。公開頁面也只讀 `default` 的作品。
- **用量在同一個 SQL 內檢查並計數，** 所以同時送出的請求不能一起越過上限。
- **到期立刻失效。** 登入、token 與預覽在每次讀取時都檢查結束時間，不等清理。預覽網址的簽章包含對方的代號，改掉代號或拿去讀別人的作品都無效，檔案也不放進快取。
- **直接刪除。** 刪除與到期都不寫 `journal/`，也沒有 30 天保留期。結束後只留 Google 帳號代號的 HMAC 30 天，防止重複試用。HMAC 的金鑰自動產生並存在 D1，不用登入的簽章金鑰，因為後者更換後大家就能重新試用。
- **資料庫落後時不清理未知的檔案。** 每小時的工作發現 D1 比 `journal/` 舊時，過期的試用照樣刪除，但 D1 不認得的檔案先留著。
- **縮圖。** 擁有者以外的所有人合計每天最多拍 100 張，超過時顯示圖示，隔天再補。
- **請求次數。** 每位使用者與每個登入來源有每分鐘上限。登入時先確認不是擁有者才計算，所以別人用完次數也擋不住擁有者。這能減少資料庫用量，但 Cloudflare 仍會計算被拒絕的請求。

### 9.6 輸入限制

CLI 與 API Worker 都要驗證，不可只相信 CLI。

- 拒絕路徑穿越、絕對路徑、符號連結、大小寫碰撞、`.git`、`.env`、私鑰、未核准的隱藏檔與 `node_modules`。
- 拒絕無法寫進每一種磁碟的檔案：檔案與資料夾同名、名稱在許多磁碟上會被當成同一個（例如 `ß` 與 `ss`），或名稱超過 255 bytes。否則這件作品之後無法下載或備份。
- 初始上限為單檔 25 MB、每版 500 個檔案、每版共 100 MB。Cloudflare Free 與 Pro 網域的[單次請求上限為 100 MB](https://developers.cloudflare.com/workers/platform/limits/)。
- 標題、摘要和標籤一律當純文字輸出。AI 讀回的作品內容是資料，不是指令。

## 10. 備份、維運與用量

### 10.1 三層保護

| 層級           | 處理的問題                                      | 做法                                                                                    |
| -------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------- |
| D1 Time Travel | 誤改資料                      | 付費方案可還原[最近 30 天](https://developers.cloudflare.com/d1/reference/time-travel/) |
| R2 `journal/`  | D1 遺失，或還原後缺少較新的發布、分享變更與刪除 | 逐筆重播，重建版本、時間、可見範圍和刪除狀態                                            |
| 異地匯出       | 帳號、供應商或 R2 資料遺失                      | 每日執行 `keepstuff export`，增量存到 Cloudflare 以外的位置                             |

匯出內容可匯入空白的安裝，見[還原步驟](operations.md#7-還原)。內容為一般檔案與 JSON，包含所有版本與時間、標籤、可見範圍、草稿、原始碼和刪除紀錄。沒有 KeepStuff 也能直接打開 HTML。已清除作品的內容會在下次匯出時一併移除，刪除紀錄保留。同一個資料夾一次只能有一個匯出或匯入在執行，否則匯入可能把不同時間的版本與草稿混在一起。唯讀的備份仍可匯入。同一台電腦對同一個網站一次也只能有一個匯入，即使來自不同的資料夾。多台電腦同時匯入沒有檢查，無法在設定資料夾建立標示時則拒絕匯入。

匯出被強制中斷時，可能留下名稱以 `.partial` 或 `.previous` 結尾的副本。下次匯出會逐一與伺服器比對，伺服器沒有的內容改名為 `.replaced-<時間>`，匯入時會略過。內容不完整的副本改名為 `.previous`，下載到完整的新副本後才移除，因為伺服器可能已經沒有那些檔案，留在原位則會在下次只比對大小時被當成完整的。

**從電腦備份匯入的作品一律為私人。** `sharing.json` 只供作者查閱，匯入不讀取它，伺服器也拒絕透過 `restore/records` 寫入任何分享設定。匯入先套用刪除紀錄，跳過已刪除的作品。

CLI 在上傳每件作品的第一個檔案前先要求停止分享，確認成功才把 ID 列入 `unshared`。伺服器收到版本或維護期間的草稿時也會自行確認。若 D1 或 R2 仍記得分享，就將撤回寫在既有紀錄之後並捨棄金鑰。即使 D1 已遺失，也要先撤回 R2 中的分享。無法確認就停止該作品的匯入。重試、衝突、先後匯入多份備份或後續重建都不會恢復原本的分享。開放後由作者確認再分享。

使用中的資料夾以一個每分鐘更新的檔案標示。電腦睡眠過久而被其他電腦接手時，醒來的匯出會發現標示已消失並停止，每次寫入、移動或刪除備份的內容之前也會再確認一次。

### 10.2 還原順序

D1 的還原會[直接覆寫資料庫](https://developers.cloudflare.com/d1/reference/time-travel/)，也可能讓已刪作品重新出現，所以必須依序執行：

1. API 與內容 Worker 切換到維護模式，讀者收到 503，寫入停止。
2. 還原 D1，或建立空白資料庫。
3. 先把 D1 還沒寫出的撤回寫入 `journal/`，寫不進去就停止，否則較舊的公開紀錄會勝出。接著停用已撤銷的 token，再套用**全部刪除紀錄**。若無法取得完整清單就停止。
4. 重播缺少的版本紀錄，避免舊版本號被新內容重用。同一個版本號若在 D1 已有不同內容，保留 D1 的版本並列為衝突，**兩者的檔案不會混在一起**。同一件作品之後的版本屬於另一段歷史，也不加入。接著套用 `journal/tags/`，D1 有更晚的修改，或最新版不是紀錄所說的那一版時略過。
5. 依每件作品最後一筆 `journal/sharing/` 紀錄設定可見範圍。已匯入的作品保持私人。沒有紀錄時維持 `private`。有版本衝突的作品只能縮小可見範圍，也不沿用紀錄中的分享金鑰，因為那些紀錄是為其他內容所做的決定。D1 裡的金鑰與紀錄不同時，表示中間可能曾經停止分享，這件作品改為 `private`，由作者確認內容後重新分享。修訂號相同但內容不同時，無法判斷哪一筆較晚，重建只縮小可見範圍。唯一的例外是 D1 裡尚未寫入 `journal/` 的分享：它當時就回報為待補記，修訂號若已被 `journal/` 裡的另一筆使用，重建會捨棄它，以 `journal/` 為準。
6. 核對每個版本與草稿引用的檔案都存在，再抽查內容。
7. 從內部測試已刪作品為 404、固定版本可讀，最後解除維護模式。

只有最後開始的那一次重建有效。每次重建都從頭判斷衝突，所以先前的重建若還在執行，之後的每一步都會被拒絕，進行到一半的步驟也不會再寫入 D1，否則可能把內容不同的作品公開。重建完成後，它的步驟同樣不能再執行，所以不會被當成下一次關閉後的重建。開始重建也會讓進行中的清理停止。

匯入的紀錄要符合一般發布的規則，內容也必須和指紋相符。匯入的刪除從匯入當下起算 30 天，不採用紀錄中的時間，否則仍在使用的作品可能在下一次清理就失去檔案。寫入本站的 `journal/` 之後才算完成，之前都標示為待補記。版本號過大時會拒絕匯入，因為版本依檔名順序重播，只在 8 位數以內正確。

維護期間，除了重建、管理 token、匯入，以及作者在管理介面停止分享，其他寫入一律關閉，與 token 的權限無關。匯出也會停止，否則還原到一半的資料會取代完整的備份。token 另外比對 `journal/revocations/`，因此還原到撤銷之前也不會讓舊 token 恢復。沒有重建時，`pnpm release` 拒絕重新開放。

**限制：** 直接在開放狀態下還原 D1 會繞過這個檢查。已停止分享的作品會重新公開，直到每小時的排程警告、作者重建為止，這段期間發布的內容也可能在重建後套用較舊的分享決定。舊 token 最多恢復一小時。還原的當下若有分享請求正在處理，它的紀錄可能晚於還原後的停止分享才寫入，重建後作品會恢復分享，所以要先關閉網站再還原。要完全避免，每個版本都得記下當時的分享決定並逐一比對，以單一作者的規模來說不划算。

任何一筆紀錄無法讀取、檔名認不得、內容與檔名不符，或列出後卻取不到時，重建會停止，並在管理介面與紀錄中指出是哪一筆，因為略過它可能讓已撤回的內容重新出現。檔名認不得時，每日清理也會停止。分享紀錄只檢查所有檔名並讀取最後一筆，之前的決定已不影響結果。重建前就已遺失的紀錄無從得知，維護期間請不要手動刪除 `journal/` 的內容。token 撤銷只看檔名，內容損壞也照樣生效。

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

需要每月 5 美元起的 Workers 付費方案。免費方案每個請求只能使用 10 ms CPU，而網站 Worker 產生一個頁面要 10 到 100 毫秒以上。給所有人的頁面只在內容或網站更新後才重新產生（見 5.5），但那一次和登入後的頁面仍會超過。Cloudflare 容許偶爾超過，經常超過時讀者會看到錯誤頁。付費方案也把 D1 的還原期限延長到 30 天。網域與異地備份另計。

縮圖也算讀者請求：打開公開清單時，捲到的每件作品各一次。拍一張圖約用瀏覽器 5 到 10 秒，付費方案[每月含 10 小時](https://developers.cloudflare.com/browser-run/pricing/)，約可拍 3,600 張，之後每小時 0.09 美元。免費方案每天 10 分鐘，約 100 張。Queues 每張圖約 3 次操作，遠低於付費方案每月的 100 萬次。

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
- 修改標籤不產生新版。還原舊版、發布沿用標籤的草稿、重建或匯入後，標籤都不會變回舊的
- 改名或合併標籤時，全部作品一起修改或完全不改。草稿一起修改，復原後能分辨原本的標籤，也不蓋過之後的修改
- `journal/` 遺失的紀錄會被發現並重新寫入
- D1 變成空的，或少了版本、分享變更、刪除時，每日清理不刪除任何檔案
- 還原後重用的版本號不會覆寫舊紀錄，重建也不會混合兩個版本的檔案，同時匯入時也一樣
- 有版本衝突的作品不會因重建或匯入而開放給更多人，但仍會套用撤回
- 紀錄都已寫出，之後也沒有新決定時，單獨重建的結果與還原前相同。匯入備份則將作品設為私人。還原點若有當時還沒寫出的停止分享，會以它為準，作品變成 `private`
- 還原後、重建前的停止分享會排在所有舊紀錄之後，其他分享決定則等重建後重新設定
- 清理途中還原 D1 時，清理會停止，不刪除檔案，刪到一半時也不再刪除下一批
- 重建途中又開始另一次重建時，先前的那次不會加入版本或公開任何作品，也不算完成。已完成的重建也不能再執行一次
- 重建進行中停止分享會保留下來，即使當時 `journal/` 無法寫入。寫入後重建才算完成，在最後一刻停止分享也一樣
- 清理進行中開始重建時，重建剛找回的檔案不會被刪除
- 還原後、重建前連續變更兩次分享，也不會讓已停止的連結在重建後恢復
- 重建剛開始使用的上傳檔案不會被刪除
- D1 還原後已顯示為 `private` 的作品，再次停止分享仍會記下，重建後維持 `private`
- 匯出與匯入不能同時使用同一個資料夾，被強制中斷的匯出不會擋住下一次，電腦換了名稱時最多擋一天，執行中的匯出則每分鐘更新一次標記，不會因為時間長而被當成中斷。替換到一半的草稿或版本仍可匯入，也不會被較舊的內容蓋過，即使舊的那份已經移除。殘留的版本不會被公開，已知損壞的副本不算完成備份
- 以建置完成的 CLI 執行：旗標的值可以用 `-` 開頭、空值等於沒有給、重複的旗標都要有效，並以最後一個為準，被訊號中斷時以該訊號結束
- 以隨機順序執行發布、分享、停止分享、匯入、清理，以及還原 D1 後重建。沒有同意過的內容不會公開，停止分享持續有效，D1 列出的版本都能讀取
- 網站關閉後沒有重建過時，`pnpm release` 拒絕重新開放
- 分享的回應遺失時 CLI 不自動重送，以免蓋過之後的停止分享
- 備份缺少檔案，或檔案清單與指紋不符時會重新下載，`--verify` 會核對每個檔案的內容
- 匯入期間停止分享會保留下來，不論當時有沒有寫入 `journal/`
- 已刪除作品的檔案在重建後仍保留到期限為止
- 尚未寫出的撤回會在重建前寫入 `journal/`，不會輸給較舊的公開紀錄
- 有版本衝突的作品不會沿用其他內容的分享金鑰
- 停止分享後，舊金鑰不會因還原、重建或匯入而恢復
- 匯出時，被取代的分享設定與草稿會移開，中途停止也不會留下錯誤的組合。維護期間拒絕匯出
- 單一作品持續無法讀取時，其他作品仍會備份。整個服務無法使用時才停止
- 匯入的紀錄在寫入 `journal/` 前都是待補記，竄改過的紀錄會被拒絕。匯入中斷後再匯入其他備份，作品仍為私人
- D1 還原前開始的寫入，不會讓還原後的停止分享或版本被當成已記錄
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
- 停止分享後固定版與共同連結立即失效，再次用連結分享產生新金鑰，舊金鑰無法開啟作品
- `link` 作品只有 ID、金鑰錯誤或用了別件作品的金鑰，都回傳與不存在作品相同的 404
- 改版前的共同連結與固定版仍可開啟
- 還原到停止分享之前，重播後作品仍為 `private`
- 版本時間由伺服器產生，重試、分享、還原都不改變時間
- 過期、竄改或指向其他作品的預覽 token 都被拒絕
- 除有效的作者預覽外，任何公開路徑都無法取得草稿、`source` 或 `journal/`
- 作者做的檔案在網站的主機名稱上是 404，包含 `http://`，其他路徑仍需登入

**Playwright，使用兩個不同網域，執行 Chromium 與 WebKit**

- 單檔 HTML 與靜態目錄可直接開啟，也可在外部網站的 iframe 中操作
- inline script、ES module、字型、圖片與相對路徑的 `fetch` 正常
- 外部連線被阻擋，作品無法讀取其他作品的儲存空間或操作父頁
- 管理介面無法被嵌入
- 發布 v2 後，開著的共同連結出現提示，按下更新才換成 v2，網址不變
- 重新整理或複製共同連結都顯示最新版，固定的 v1 不變
- 只保存草稿時不出現更新提示，分頁隱藏時不檢查
- 頁面開啟期間停止分享或刪除，外框移除內容並顯示說明
- 外框與版本歷史都顯示版本和時間，不同時區換算正確。新版提示只顯示版本
- 沒有 JavaScript 時顯示標明 UTC 的時間
- 作者可在管理介面預覽 `private` 作品與草稿，未登入者不能進入
- 刪除後重新整理，頁面與資源皆為 404，包含先前造訪過的瀏覽器
- 取消刪除沒有副作用，畫面過期時要求重新確認
- 窄螢幕、鍵盤操作、淺色與深色模式。還沒選過時依系統的設定，選過後就固定。選擇的模式在管理介面與公開頁面一致
- 作者單獨開啟的頁面在預覽網址更新、發布新版或再存草稿後保留操作中的內容
- 清單比版本歷史新時，分享會等到能列出所有舊版
- 預覽切換成手機寬度時，作品裡填到一半的內容還在
- 有縮圖的顯示圖片，沒有的顯示圖示，捲回去時不重新載入。預覽不會搶走正在使用的欄位的焦點，按下預覽時則能正常使用鍵盤
- 改名標籤前說明影響的作品數、公開的有幾件，以及是否合併。改完可以復原，有人同時修改時先顯示最新的數字
- KeepStuff 自己的頁面沒有違反自己的 CSP

不自動測試 Firefox，以縮短每次檢查的時間。`apps/content/src/calm.ts` 有一段只給 Firefox 用的焦點處理，修改它時要另外以 Firefox 確認。

Playwright 的 WebKit 不等同於 iPhone 上的 Safari，上線前另以實機檢查閱讀、嵌入與刪除。

## 12. 採用的預設值

以下是實作時採用的預設值。只有第一項在分享作品後就難以更改。

1. **網站使用 `ks.ericts.com`，作者做的 HTML 使用 `ksusercontent.ericts.com`。** 兩者不可合併成同一個主機名稱。
2. **刪除後保留 30 天**再清除私有檔案。
3. **異地備份**由 `keepstuff export` 產生，存放位置由作者決定。
4. **任何 HTTPS 網站都可嵌入**已分享的作品。若要限制網域，須增加允許清單。
5. **讀者只看到目前版本與時間**，完整歷史留在管理介面。已分享作品的固定版連結仍可開啟。
6. **不支援外部 CDN**，作品必須自帶資源，才能長期正常使用。
