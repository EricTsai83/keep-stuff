# 發布 CLI

CLI 以 [`keepstuff`](https://www.npmjs.com/package/keepstuff) 發布到 npm，由 GitHub Actions 執行。網站的部署是另一件事，見[部署、備份與還原](operations.md)。

只發布 CLI 這一個 package。`packages/core` 與 `packages/store` 維持 private，公開後就得對外維護它們的介面。

## 平常怎麼發布

1. **修改 CLI 時附上 changeset。** 執行 `pnpm changeset`，選擇版本幅度，用一句話寫下使用者會注意到的改變，和程式一起提交。由 AI 修改時，[AGENTS.md](../AGENTS.md) 會要求它一併寫好。
2. 合併到 `main` 後，GitHub Actions 會開啟或更新一個名為 **Release the CLI** 的 PR，裡面是累積的版本號與 `CHANGELOG.md`。
3. **確認網站已部署成功，再合併這個 PR。** 合併後會執行完整測試，通過才發布到 npm，並建立 Git tag 與 GitHub Release。

| 幅度    | 什麼時候用                                                     |
| ------- | -------------------------------------------------------------- |
| `patch` | 修正錯誤                                                       |
| `minor` | 新增功能。在 `1.0` 之前，會讓既有指令或 JSON 輸出失效的改變也用 |
| `major` | `1.0` 之後，會讓既有指令或 JSON 輸出失效的改變                 |

**忘了附 changeset 時，CI 會擋下 PR。** CI 會打包修改前後的 CLI，內容不同就必須有 changeset。CLI 也包含 `packages/core` 的共用規則與 `skills/keepstuff` 的 Skill，所以修改它們也算。只影響網站的修改不需要。

使用者不會注意到的修改，執行 `pnpm changeset --empty` 並提交產生的檔案，就不會發布新版。

## 與舊版相容

CLI 與網站分開更新，所以網站會收到舊版 CLI 的請求，CLI 也會連到還沒更新的網站。

- **先部署網站，再發布 CLI。**
- **`/api/v1` 可以做的改變：** 新增端點、新增選填的請求欄位、新增回應欄位、新增錯誤代碼。
- **不可以做的改變：** 移除或改名欄位、把選填改為必填、改變欄位的意義，或在回應的固定選項（例如 `visibility`）加入新的值。舊版 CLI 會拒絕不認得的值。
- 新增的回應欄位在 CLI 中一律視為選填，因為舊網站不會提供。
- 必須破壞相容時，新增 `/api/v2`，並保留 `/api/v1`，直到沒有人使用舊版 CLI。

## 退回與修正

npm 上的版本不能覆寫。發布了有問題的版本時：

```sh
npm dist-tag add keepstuff@<上一個正常版本> latest     # 新安裝的人立即拿到正常版本
npm deprecate keepstuff@<有問題的版本> "<原因>"         # 已安裝的人會看到警告
```

接著照平常的流程發布修正版。

## 本機版本

`pnpm cli:install` 把目前的 checkout 打包後安裝成 `keepstuff`，並更新 Skill。版本顯示為 `0.0.0-dev-<commit>`，有未提交的修改時結尾是 `-dirty`。

它與正式版是同一個 package，所以**後安裝的會取代先安裝的，不會並存**。要回到正式版，執行 `npm install --global keepstuff@latest`，用 Vite+ 管理 Node.js 時則是 `vp install --global keepstuff@latest`。

## 第一次設定

只需要做一次。npm 只允許為已存在的 package 設定 Trusted Publishing，所以第一版要手動發布。

1. 在 GitHub 的 **Settings → Actions → General** 勾選 **Allow GitHub Actions to create and approve pull requests**。沒有勾選時，上面第 2 步會失敗。
2. 在 **Settings → Environments** 新增 `npm`，**Deployment branches and tags** 選 **Selected branches and tags**，只加入 `main`。其他分支就無法發布。
3. 在最新的 `main` 手動發布第一版。npm 帳號必須啟用兩步驟驗證：

   ```sh
   npm login
   pnpm install
   cd apps/cli && pnpm publish
   ```

4. 允許 GitHub Actions 發布，需要 npm 11.15 以上：

   ```sh
   npm trust github keepstuff --repo EricTsai83/keepstuff --file release.yml --env npm --allow-publish
   ```

5. **在兩天內**合併第一個 **Release the CLI** PR，否則 npm 會讓這項設定失效，必須重做第 4 步。
6. 發布成功後，在 npm 的 package 設定 **Publishing access** 選擇 **Require two-factor authentication and disallow tokens**。

之後不需要保存任何 npm token。
