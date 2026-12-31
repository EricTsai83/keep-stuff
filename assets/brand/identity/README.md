# KeepStuff · 02C 柔光

[比較字標柔光強度及下載 SVG](index.html)

![KeepStuff 淺底與深底標誌](preview.png)

圖示採用 02C 等寬柔光版。字標保留兩個六角形 e 和 p 的斜切收筆。預設的 55% 是字標從純色到全柔光的混色比例，圖示保持原樣。所有字母均已轉為向量路徑，不必安裝字型。

| 內容 | 淺底 | 深底 | 自動切換 |
| --- | --- | --- | --- |
| 圖示與字標 | [淺底標誌](logo-light.svg) | [深底標誌](logo-dark.svg) | [自動標誌](logo-auto.svg) |
| 獨立圖示 | [淺底圖示](icon-light.svg) | [深底圖示](icon-dark.svg) | [自動圖示](icon-auto.svg) |
| KeepStuff 字標 | [淺底字標](wordmark-light.svg) | [深底字標](wordmark-dark.svg) | [自動字標](wordmark-auto.svg) |

## 使用建議

- 網站頁首使用完整標誌。瀏覽器分頁或空間不足時使用獨立圖示。
- 用 img 載入檔名以 -auto.svg 結尾的檔案，圖案會依系統配色切換。網站若有獨立的主題設定，請依實際背景指定 light 或 dark。
- 需要單色印刷、雕刻時，使用 [深色單色稿](mono/logo-light.svg) 或 [白色單色稿](mono/logo-dark.svg)。
- 柔光只用在品牌圖示和字標。介面按鈕、標題及內文沿用清楚的純色文字。

網站使用的圖檔在 `packages/theme/public/_keepstuff`，是 `icon-auto.svg`、`logo-light.svg`、`logo-dark.svg` 與 `favicon/favicon-light.ico` 的複本。更新圖案時要一起替換。

圖案只用 `clipPath` 裁切，不要用 `<mask>`。iPhone 的 Safari 會略過遮罩，讓圖示後面多出一塊方形底色。

透明 PNG 在 png 資料夾。favicon 資料夾提供淺底與深底的 16、32、48 px 圖示和多尺寸 ICO。
