# KeepStuff · 02 藏頁

[互動比較與 02D 配色](index.html) · [深淺色總覽](overview.png)

這六款沿用 111A 一筆畫系列的 02「藏頁」。點「對照原版 02」可查看原稿。每款都從右下方起筆，沿六角外框走完一圈後折回中心。圖示與 centerline.svg 皆保留一條開放路徑。

## 02D 餘燼

在應用預覽裡可以修改收筆顏色、背景模式和線寬，將目前的圖示或字標下載為 SVG。若內嵌預覽不支援下載，請在瀏覽器直接開啟解壓縮後的 index.html。配色與線寬只影響上方 02D 應用示範。分頁預覽使用固定寬度的微型版。

預設淺色版為 #13161C 搭配 #FB5224，深色版為 #F6F7F8 搭配 #FF804A。建議完整標誌四周各保留至少四分之一個圖示寬度的空間。

## 字標與圖示

02A、02C、02D 使用本輪手繪的 KeepStuff 字標，02C 把兩個 e 也畫成六角形。02B、02E、02F 分別使用 Manrope、Outfit、Sora。所有文字皆已轉成向量路徑。

| 設計 | 淺底 | 深底 | 線稿 | 設計重點 |
| --- | --- | --- | --- | --- |
| 02A 準線 | [標誌](02A-axis/logo-light.svg) · [圖示](02A-axis/icon-light.svg) | [標誌](02A-axis/logo-dark.svg) · [圖示](02A-axis/icon-dark.svg) | [中心線](02A-axis/centerline.svg) | 統一斜邊角度，拉開起筆與內折之間的空隙。 |
| 02B 柔角 | [標誌](02B-vellum/logo-light.svg) · [圖示](02B-vellum/icon-light.svg) | [標誌](02B-vellum/logo-dark.svg) · [圖示](02B-vellum/icon-dark.svg) | [中心線](02B-vellum/centerline.svg) | 外框放鬆，內折圓滑，留住原來利落的斜切端點。 |
| 02C 切頁 | [標誌](02C-gate/logo-light.svg) · [圖示](02C-gate/icon-light.svg) | [標誌](02C-gate/logo-dark.svg) · [圖示](02C-gate/icon-dark.svg) | [中心線](02C-gate/centerline.svg) | 內圈尾端的切面與前方斜邊平行。以明暗區分頂面與側面，兩個 e 沿用六角造型。 |
| 02D 餘燼 | [標誌](02D-cinder/logo-light.svg) · [圖示](02D-cinder/icon-light.svg) | [標誌](02D-cinder/logo-dark.svg) · [圖示](02D-cinder/icon-dark.svg) | [中心線](02D-cinder/centerline.svg) | 在收筆位置留一點橘紅，像書頁夾住的最後一線暮光。 |
| 02E 迴心 | [標誌](02E-core/logo-light.svg) · [圖示](02E-core/icon-light.svg) | [標誌](02E-core/logo-dark.svg) · [圖示](02E-core/icon-dark.svg) | [中心線](02E-core/centerline.svg) | 放大中心的 e，用圓弧接回六角形，把內折做成一頁翻起的弧線。 |
| 02F 銅箔 | [標誌](02F-foil/logo-light.svg) · [圖示](02F-foil/icon-light.svg) | [標誌](02F-foil/logo-dark.svg) · [圖示](02F-foil/icon-dark.svg) | [中心線](02F-foil/centerline.svg) | 收窄書脊，沿著內折的斜度排出深銅與淺金的明暗層次。 |

logo 為完整標誌，icon 為獨立圖示，micro 用於 16 px 分頁，mono 為單色版。light 和 dark 分別適用於淺底及深底。透過 img 載入 -auto.svg 時會依 prefers-color-scheme 切換。網站另有主題設定時可直接指定 light 或 dark。
