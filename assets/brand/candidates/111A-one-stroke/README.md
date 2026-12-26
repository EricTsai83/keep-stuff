# KeepStuff · 111A 一筆畫

[觀看筆順與對照原稿](index.html) · [深淺色總覽](overview.png)

六款都由一條開放路徑構成，從右側起筆，繞過六角形的外框，最後折回中心。選「看筆順」可重播單款，拖動進度條可同步比較六款。

| 編號 | 淺底 | 深底 | 筆畫 | 設計重點 |
| --- | --- | --- | --- | --- |
| 01 洄流 | [標誌](01-tide/logo-light.svg) · [圖示](01-tide/icon-light.svg) | [標誌](01-tide/logo-dark.svg) · [圖示](01-tide/icon-dark.svg) | [中心線](01-tide/centerline.svg) | 以筆壓拉出粗細，內折處向上收筆，墨綠漸變至青綠。 |
| 02 藏頁 | [標誌](02-folio/logo-light.svg) · [圖示](02-folio/icon-light.svg) | [標誌](02-folio/logo-dark.svg) · [圖示](02-folio/icon-dark.svg) | [中心線](02-folio/centerline.svg) | 用等寬線條與平切端點，保留清晰的六角形和紙邊。 |
| 03 珠光 | [標誌](03-nacre/logo-light.svg) · [圖示](03-nacre/icon-light.svg) | [標誌](03-nacre/logo-dark.svg) · [圖示](03-nacre/icon-dark.svg) | [中心線](03-nacre/centerline.svg) | 內圈向內回旋，搭配由靛藍過渡到紫色與亮藍的冷色漸層。 |
| 04 墨羽 | [標誌](04-plume/logo-light.svg) · [圖示](04-plume/icon-light.svg) | [標誌](04-plume/logo-dark.svg) · [圖示](04-plume/icon-dark.svg) | [中心線](04-plume/centerline.svg) | 外圈先細後粗，收筆回到細線。文字搭配 Newsreader 襯線字體。 |
| 05 鎏金 | [標誌](05-fold/logo-light.svg) · [圖示](05-fold/icon-light.svg) | [標誌](05-fold/logo-dark.svg) · [圖示](05-fold/icon-dark.svg) | [中心線](05-fold/centerline.svg) | 一次繞行折成三層紙邊，用銅色與金色模擬光線。 |
| 06 折光 | [標誌](06-prism/logo-light.svg) · [圖示](06-prism/icon-light.svg) | [標誌](06-prism/logo-dark.svg) · [圖示](06-prism/icon-dark.svg) | [中心線](06-prism/centerline.svg) | 內圈急轉形成折角，帶入日落的橘紅色。 |

## 素材使用

每款的 centerline.svg 都只有一條可編輯的開放筆畫。01 和 04 的完成稿將單筆變化的粗細轉為向量外框，中心線檔保留等寬骨架。其餘四款的圖示本身就是一條等寬路徑。

logo 為完整標誌，icon 為獨立圖示，micro 用於 16 px 分頁，mono 為單色版。light 和 dark 分別適用於淺底及深底。透過 img 載入 -auto.svg 時會依 prefers-color-scheme 切換。網站另有主題設定時可直接指定 light 或 dark。
