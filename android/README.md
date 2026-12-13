# Android 螢幕分享端

Android 8.0 以上可控制 Windows 或 Mac，也可讓電腦操作手機或平板。請在兩端安裝[最新正式版](https://github.com/blizzard-new/remote_control/releases/latest)，從裝置列表選擇連線對象。

首次連線時，在控制端輸入分享端的四位數，核對識別字串後按「允許操作」。要控制 Android，請先透過「啟用手機觸控操作」在系統開啟這個 App 的無障礙手勢服務。電腦支援點擊、拖曳、長按、捲動、Esc 返回及 Home 回主畫面。已配對裝置可點名稱連線，兩個方向共用這次配對；每次分享仍需裝置上的同意，可從通知停止。鎖定螢幕與系統權限操作須在手機上完成。

以下的區網專用模式位於「進階連線設定」。這個模式可選 H.264 畫質並在瀏覽器觀看。

## 測試版建置與安裝

僅在測試裝置使用下列指令。測試版無法與正式版互相覆蓋，切勿將測試 APK 更名後上傳至 Releases。

用 Android Studio 開啟本目錄，安裝 Android SDK Platform 35，使用 Gradle 8.9、Android Gradle Plugin 8.7.3 和 JDK 17。選取已啟用 USB 偵錯的手機，按 Run 安裝。命令列亦可在本目錄執行：

```sh
./gradlew :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

安裝完成後即可拔除 USB，日常分享使用 Wi-Fi 或私人 VPN。

## 用三星鍵盤觸控板操作電腦

1. 在被控制的電腦上啟動桌面分享。使用區網啟動器時，核對電腦顯示的 SHA-256 指紋，將相符的 `trusted-root.crt` 安裝到三星平板的「CA 憑證」。公開可信憑證可直接連線。
2. 在平板 App 的首頁選「連接電腦（鍵盤觸控板模式）」，輸入電腦顯示的 HTTPS **觀看網址**，再輸入連線碼。請在電腦上核准這台裝置操作。此模式使用 Android System WebView，建議保持更新。
3. 將指標移到遠端畫面，試著在長頁面慢慢向上、向下滑，再在寬表格向左右滑。App 會讀取鍵盤觸控板或滑鼠的原生 Android 捲動軸，保留兩軸的小數增量。在連線表單、畫面邊框或僅觀看模式中，捲動交給 WebView 處理。返回鍵可離開連線。

## 在電腦上觀看

1. 將手機與電腦接到同一個允許裝置互連的 IPv4 Wi-Fi。兩地連線可先依下節連上私人 VPN。開啟「遠端螢幕分享」，開始前選擇畫質，再按「選擇分享畫面」。預設的 H.264 模式適合支援 WebCodecs 的桌面瀏覽器；取消勾選即可使用相容模式。在 Android 的原生提示中選擇要展示的內容並同意。在支援的平台上可選擇單一應用程式。
2. 在電腦瀏覽器輸入手機顯示的 **https 網址和埠號**。手機使用 Android Keystore 內的專屬自簽憑證。首次連線時，在瀏覽器的憑證資訊中比對憑證 SHA-256 指紋與手機顯示的完整值，再接受該裝置的憑證。指紋不同時請關閉該網頁。
3. 在電腦頁面輸入手機顯示的配對碼。手機上的配對資訊頁有螢幕擷取保護，在分享整個螢幕時請切換到要展示的 App，電腦便會看到畫面。其他觀看者可以用同一組網址及配對碼加入。
4. 按手機 App 或通知的「停止分享」，或使用系統投放控制項結束。分享結束後，所有觀看連線都會中斷，舊配對碼隨即失效。下一次分享會產生新配對碼。

從舊版更新後若手機產生新的 TLS 簽章金鑰，請重新核對手機顯示的憑證指紋。

使用訪客 Wi-Fi 或基地台的「用戶端隔離」時，兩台裝置可能無法互連。如果瀏覽器政策禁止接受裝置自簽憑證，請使用能核對並接受該憑證的受控瀏覽器。

## 透過私人 VPN 跨網路觀看

先將手機與電腦加入可互相路由的私人 VPN，例如團隊既有的 WireGuard 或 Tailscale 網路。在 Android 啟用 VPN 並允許此 App 使用 VPN，再開始分享。手機會顯示 VPN 網址。在遠端電腦上比對憑證並依相同方式配對。VPN 的路由與存取規則必須允許電腦連入手機顯示的 TCP 埠。單純變更出口 IP 的商業 VPN 通常不提供裝置互連。

服務只綁定目前 Wi-Fi 或 VPN 的單一私人 IPv4 位址，可使用 RFC 1918、100.64.0.0/10 或鏈路本地位址。請在 Wi-Fi、VPN 或位址變更後重新開始分享並使用新網址。

## 傳輸與限制

H.264 模式使用 MediaCodec 的輸入 Surface，編碼一次即供所有觀看者共用。畫面依原始長寬比縮放，最高 1920 × 1080（直向為 1080 × 1920），目標 30 fps，編碼器無法使用該尺寸時會嘗試較低解析度。Android 10 以上優先選用硬體編碼器。電腦使用 WebCodecs 解碼，觀看期間關閉分頁即可離開，在手機仍分享時可重新連線。實際幀率取決於畫面更新、裝置編解碼能力及網路頻寬。

相容模式以 JPEG 傳送畫格，依長寬比縮至長邊最多 1280 畫素，目標約 12 fps。遇到不支援 WebCodecs、解碼失敗或手機編碼器失敗時，停止分享，取消勾選 H.264 後重新配對。

兩種模式均使用 Android MediaProjection 和前景服務。畫面旋轉或 Android 改變分享區域時，程式會調整原本的虛擬顯示器。音訊、反向觸控、跨網際網路中繼及 iOS 主機仍未實作。Android 的安全畫面可能顯示為黑色。

配對碼透過 HTTPS 表單傳送，配對成功後由僅限該工作階段的 Secure、HttpOnly Cookie 辨識觀看者。持有當次配對碼即可觀看。可從手機 App 查看觀看數量。要撤回已分享的配對碼，請停止該次分享。

## 在 Android 模擬器驗證

預備英文介面的 Android 13（API 33）AOSP 模擬器，接上模擬器的 AndroidWifi。執行下列指令。測試依序從 App 開啟兩次分享，在系統的螢幕擷取確認對話框按下同意，使用畫面上的憑證指紋與配對碼驗證 HTTPS 連線，讀取 JPEG 與 H.264 串流，並從 App 停止分享。

```sh
adb shell svc wifi enable
./gradlew :app:connectedDebugAndroidTest
```

若只需建置與檢查，執行 `./gradlew :app:assembleDebug :app:assembleDebugAndroidTest :app:testDebugUnitTest :app:lintDebug`。

## 正式版發行

正式版沿用 0.5.20 的金鑰。離線加密備份金鑰庫和密碼並分開保管，勿提交到 Git 或 CI。儲存庫只存放公開憑證的 SHA-256 指紋 `android/release-cert.sha256`。不要為了讓檢查通過更換指紋。

1. 提升 `versionCode`、`versionName` 和各平台版本，合併至 main。記下相同原始碼的 Build and test 成功執行編號。
2. 在乾淨的 main 工作目錄設定 `ANDROID_HOME`、`ANDROID_RELEASE_KEYSTORE` 和 `ANDROID_PASSWORD_FILE` 的絕對路徑。從儲存庫根目錄執行以下指令，將版本與執行編號換成當次的值。

```sh
tag=v0.5.21
build=123456789
sha=$(git rev-parse HEAD)
previous=$(mktemp -d)
gh release download -p RemoteControl-Android.apk -D "$previous"
(cd android && ./gradlew :app:assembleRelease)
bash packaging/sign_android.sh "$tag" "$previous/RemoteControl-Android.apk" packaging/release
gh release create "$tag" --draft --target "$sha" --title "Uniway Remote $tag" --notes-file /path/to/release-notes.md
git switch -c "release-assets/$tag"
echo "$build" > packaging/release/build-id
git add -f packaging/release/RemoteControl-Android.apk packaging/release/build-id
git commit -m "Stage signed APK for $tag"
git push origin "release-assets/$tag"
```

3. GitHub Actions 的 Verify and stage release downloads 會檢查 main 來源、測試結果、套件名稱、正式簽章、非偵錯狀態、版本遞增，在 Android 15 模擬器以舊 APK 覆蓋升級至新版。全部通過後才會將對應平台的檔案與 SHA256SUMS.txt 上傳到草稿。
4. 核對草稿內唯一 APK 的 SHA-256 與簽名後的檔案相符，再用 `gh release edit "$tag" --draft=false --latest` 發布。不要手動替換草稿附件。發行分支不合併入 main。

Android 正式版啟動或隔六小時後回到前景時檢查 GitHub。背景下載只在 App 仍執行時進行。按「立即更新」後會再次驗證大小、SHA-256、套件、版本和正式簽章，透過 Android 系統安裝程式原地更新。配對與個人設定不存入更新快取。
