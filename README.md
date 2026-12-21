# Remote Control 遠端桌面

Windows、Mac、Linux 和 Android 可以互相連線。手機可用觸控、滑鼠及鍵盤操作電腦，電腦也可點擊、長按、拖曳和捲動手機畫面。第一次配對輸入四位數，後續可直接點選已配對的裝置。

[桌面裝置中心](docs/device-center.png) · [手機裝置詳情](docs/device-detail-mobile.png)

## 下載與跨網路連線

用手機、平板或電腦開啟同一個[下載頁](https://github.com/blizzard-new/remote_control/releases/latest)。Windows 選擇 Setup 安裝檔。Mac 的「關於這台 Mac」若顯示 Apple M 系列，選 arm64，Intel 則選 x86_64。下載相符的 PKG 安裝到「應用程式」。Android 下載 APK 後安裝。

1. 安裝 0.5.5 後，Android 啟動後直接進入裝置列表。「目前連線」只計入已獲准、仍在進行的連線。舊版沒有辨識名稱的配對會單獨收在「舊版配對紀錄」。「新增連線」可輸入另一台裝置的四位數，輸入最後一碼即送出。首次在被控端核對識別字串，選「允許操作」或「允許觀看」。這個選擇也決定後續可直接重連的權限。
2. 第二次在裝置列表點對方名稱，再按「遠端控制」或「觀看模式」。雙方保有配對紀錄且主機待命時，會依該裝置先前獲准的權限直接連線。兩端使用 0.5.3 或更新版本時，重新輸入對方目前的四碼也會辨識已有的配對。交換控制方向或把觀看升級為操作時，由新被控端首次授權。可在被控端點「解除配對」撤銷信任。
3. 手機控制 Windows 或 Mac 會自動進入全螢幕。點一下浮動圓鈕可展開或收起工具列。按住圓鈕即可拖到其他位置，重新連線時會沿用。點選可辨識的遠端文字欄位會開啟手機鍵盤，支援中文選字。長按 Backspace 或 Delete 可連續向後或向前刪字，放開後停止。自繪輸入欄可按浮動工具列的鍵盤圖示。從手機複製文字後，點選電腦上的輸入位置，再按工具列的「貼上」。文字會寫入電腦的剪貼簿並貼到目前欄位，支援中文、換行及 Tab。在遠端電腦選取文字後，按 Ctrl+C、⌘C 或工具列的「複製」，即可貼回遠端或切到 Android 其他 App 長按貼上。從遠端右鍵選單點「複製」也會同步新複製的純文字（每次最多 8192 字元）。瀏覽器限制寫入剪貼簿時，點「存到本機」。Mac 首次需同意螢幕錄製與輔助使用。電腦控制 Android 時，在手機裝置列表點「我的手機連線碼」，把顯示的四碼輸入電腦。在手機啟用「遠端桌面觸控操作」，按「開放整個螢幕連線」，完成 Android 的螢幕分享授權並對這台電腦選「允許操作」。分享期間，這台電腦中斷再連會沿用授權。停止分享後，下一次開始分享仍需確認 Android 的系統提示。
4. 在遠端工具列的「畫面設定」分別選擇解析度上限（540p、720p、1080p、1440p）、編碼畫質及目標幀率（30、60、120 fps）。最高為 2560 × 1440／120 fps，直向時交換寬高，並保留來源比例。首次使用預設為 1440p／30 fps、清晰（文字優先）。選單會顯示解碼後的寬高、每秒實際顯示的畫格數和傳輸格式。鮮明文字與細節較多的場景會使用較多頻寬，實收幀率依裝置及網路而定。

要用 Mac 或 Windows 操作 Android，在電腦的裝置列表選手機，點「操作手機」。手機正連到電腦時，也可從「目前連線」點「操作手機」。首次在手機開啟「遠端桌面觸控操作」、分享整個螢幕，並對這台電腦選「允許操作」。先前只允許觀看時，可由觀看工具列按「要求操作」升級。已授予操作權限的同一台電腦，在當次系統分享仍有效時可直接重連。只想看畫面可在裝置列表選「觀看手機畫面」。

若手機已配對卻無法操控 Mac，請喚醒 Mac，開啟「應用程式」裡的 RemoteControl。在「進階設定」按「重新讀取權限」，可核對正在執行的 App 路徑和 macOS 回報的螢幕錄製、輔助使用、鍵鼠事件權限。如果系統設定已開啟兩個開關，但目前程序仍未取得權限，可按「重新開啟 RemoteControl」，再從手機點原配對重連。

Android 正式版從 0.5.21 起會在開啟時自動檢查、下載並驗證新版，可能使用行動數據。到「進階設定 → 軟體更新」按「立即更新」，在 Android 系統視窗確認即可保留配對和設定。第一次可能需要允許此 App 安裝更新。若系統清除快取，App 會重新下載。桌面版按「立即更新」會下載並驗證對應平台的安裝檔。

**曾安裝 0.5.19 的 Android 使用者**　該次 GitHub APK 誤用了測試簽章，Android 無法直接覆蓋。解除安裝會清除平板的配對與設定，請先確認可以在各台電腦重新配對，再移除舊版並安裝[正式版 APK](https://github.com/blizzard-new/remote_control/releases/latest/download/RemoteControl-Android.apk)。已安裝 0.5.20 正式版的裝置可以直接更新，不需解除安裝。詳見[發行檢查](android/README.md#正式版發行)。

預設服務網址為 `https://remote.uniway-tw.com`。自架使用其他服務時，請在兩端的進階設定填相同 HTTPS 網址。[服務部署說明](deploy/README.md)

若出現作業系統或瀏覽器的安裝提示，可先核對 Releases 裡的 SHA-256。Mac App 採 ad hoc 簽署，首次開啟可能需要在「系統設定 → 隱私權與安全性」允許；Windows 尚未採用商業程式碼簽章。

## 查看電腦是否在線

從 0.5.22 起，「裝置列表」會顯示已配對裝置的狀態，點名稱可查看說明，遠端工具列的「切換主機」也會標示狀態。

- 綠色「在線」表示對方的 Uniway Remote 有回應。實際操作仍依照先前授權與作業系統權限。
- 藍色「已連線」表示正在觀看或控制，會計入「目前連線」和在線台數。
- 灰色「離線」表示配對服務目前找不到對方。電腦可能在休眠、已停止待命，或配對已被移除。
- 橘色「無法確認」表示連線逾時、網路中斷或配對服務沒有回應。

兩台主機的情況下，保持列表開啟約每 12 秒更新一次，也可按列表上方的重新整理按鈕。裝置較多時檢查間隔會增加。切到背景或收起遠端工具列後暫停檢查。狀態查詢只使用已配對裝置的通道，不會要求畫面或控制權。沿用現有中繼服務即可。

## Windows 開機與鎖定登入

從 0.5.23 起，已配對的 Windows 電腦即使顯示「離線」，也能在裝置列表選「開機與解鎖」。Windows 家用版可搭配 [Chrome 遠端桌面](https://remotedesktop.google.com/access/) 登入。這項獨立服務須事先設定，Uniway 本身在 Windows 使用者登入後才會啟動。

1. **先在電腦設定一次**　開啟 Windows 安裝版 Uniway，完成配對並允許操作。到「進階設定 → 開機與鎖定登入」按「設定 Chrome 遠端桌面」，使用自己的 Google 帳號設定「遠端存取」，依提示安裝主機並設定專用 PIN。請勿把 PIN 或 Windows 密碼給他人。
2. **離開前測試**　回 Uniway 按「重新檢查」。這裡會顯示 Chrome 遠端桌面服務狀態與目前 Windows 帳號的 Uniway 啟動登錄，無法確認 Google 帳號權限。請先用 Win+L 鎖定，測試下方步驟，再重開機測試一次。電腦須保持喚醒，登入前就能連上網路。
3. **從平板或另一台電腦登入**　點「裝置列表 → 該台 Windows 電腦 → 開機與解鎖」。若 Uniway 尚未啟動或出現鎖定提示，點「開啟 Chrome 遠端桌面」，以同一 Google 帳號選擇同一台電腦。完成驗證後，直接在遠端 Windows 登入畫面輸入密碼，登入原本配對的使用者。
4. **回到 Uniway**　切回 App 或分頁，若仍顯示等候頁，可按「已登入，接回 Uniway」。控制端最多等候 5 分鐘，主機回應後重新檢查配對並照原授權連線。按「取消連線」可停止等候，逾時後重新點選裝置即可。用完請中斷 Chrome 遠端桌面的連線。

這個流程不會開啟自動登入。解除 Uniway 配對不會停用先前設定的 Chrome 遠端桌面，若不再使用，請另在 Google 的「遠端存取」移除主機。兩者均無法處理作業系統啟動前的磁碟解鎖，例如 BitLocker 開機 PIN 或 Intel Mac 的 FileVault。

## 實驗室雙主機

在 Windows 和 Ubuntu 各完成一次配對，分別授予手機操作權限。裝置列表會保留兩台主機，連線時可在浮動工具列選「切換主機」直接換到另一台。與新版電腦的已配對連線意外中斷時，控制端會重新連接同一台主機，並沿用原先的觀看或操作模式。按取消即可停止重試。

**Windows 10／11 x64**　保留 HDMI 連線，在 Uniway Remote → 進階設定 → Windows 虛擬顯示器下載工具。App 核對發行檔的 SHA-256 後會開啟 VDD Control，請按 Install 完成管理員授權。在 Windows 顯示器設定選「延伸這些顯示器」，用手機切到新增的螢幕，確認能看到桌面並操作後再拔掉 HDMI。可從 VDD Control 移除驅動程式。Windows 版在使用者登入後自動從通知區域待命。重新開機停在首次登入畫面時，Uniway Remote 仍需等候使用者登入。

**Ubuntu amd64**　虛擬模式會建立獨立的 1920 × 1080 X11/Xfce 桌面，和實體螢幕可以顯示不同的視窗。檔案與已授權的配對沿用同一個 Linux 使用者。先在一般桌面完成配對、確認手機可操作，再在一般主機按「停止接受連線」並關閉其分頁。用完成配對的帳號執行：

```sh
sudo apt install xvfb xauth dbus-x11 xfce4 xfce4-terminal gir1.2-webkit2-4.1
uniway-remote-headless enable
```

啟用時會登錄 systemd 使用者服務並開啟 linger，開機後即使尚未登入實體桌面也會啟動。磁碟若需要開機解鎖，須先讓作業系統完成開機。重新從手機選取原本配對的 Ubuntu 主機即可進入虛擬桌面。`uniway-remote-headless status` 可查看狀態，`uniway-remote-headless disable` 可停止及取消此服務的開機啟動。若須換用自訂配對服務，請在 systemd 使用者服務設定 `REMOTE_RELAY_URL` 為原本配對的 HTTPS 網址。

## 選擇連線方向

| 你想做的事 | 在被分享的裝置上 | 在觀看裝置上 |
| --- | --- | --- |
| 三星平板、手機或電腦操作 Windows | 啟動 Windows 主機，分享整個主螢幕並授權操作 | 用瀏覽器開啟觀看網址、輸入連線碼 |
| 三星平板、手機或電腦操作 Mac | 啟動桌面服務，授權瀏覽器錄製螢幕、授權啟動服務的程式使用「輔助使用」 | 使用相同的觀看網頁 |
| 操作 Linux 桌面 | 在單螢幕的原生 X11 工作階段啟動服務 | 使用相同的觀看網頁 |
| 電腦操作 Android 手機或平板 | 開啟觸控操作、分享螢幕並授權電腦 | 輸入四碼或點選已配對的手機 |

進階區網模式下，Windows、macOS 和 Linux 主機可用桌面版 Chrome 或 Edge，透過瀏覽器的螢幕選擇器分享。分頁或單一視窗可供觀看。要授予遠端輸入，請使用單螢幕桌面並選取整個主螢幕。Wayland 支援度依瀏覽器的擷取能力而定，目前僅提供觀看。Android 與 iOS 的瀏覽器可作為桌面的觀看端；手機分享端提供 Android 版本。

## 在 Windows 或 Mac 啟動

直接開啟桌面版會進入跨網路模式。本機控制頁優先使用 8443，若已被占用，程式會自動改用可用的連接埠。

### 0.5.20 連線與操作

兩端都更新後再連線。「捲動速度」的自動模式會依顯示比例調整到 1.25～3 倍。需要逐格捲動時可手動選 1 倍。滑鼠與觸控仍對準畫面上的實際位置。輸入傳送頻率上限為每秒 120 次，實收幀率會受主機、網路和解碼速度影響。

- **雙向文字**　已授權操作的裝置會自動交換連線後新複製的純文字，每次最多 8192 字元。觀看模式不交換剪貼簿。連線期間在其他 App 複製的文字也可能傳到對方，處理密碼等敏感資料前請先結束控制。瀏覽器限制存取時可用工具列的「存到本機」或「貼上」。
- **Android**　在其他 App 複製後，回到 Uniway 的控制畫面，或被控手機的「我的手機連線碼」頁面，才可同步。Android 標成敏感的文字不會自動傳送。電腦控制 Android 時，可先在手機開啟一般 App，從電腦複製或按「傳至手機」，再長按手機輸入欄貼上。
- **Windows 10／11 鎖定**　按 Win+L 後，畫面、輸入與文字交換會暫停，解鎖後才恢復。跨網路登入請參考[開機與鎖定登入](#windows-開機與鎖定登入)。

Windows 安裝版使用 Microsoft Edge WebView2。第一次開啟後，會在此 Windows 使用者每次登入時於背景自動待命。按視窗右上角的 X 會收進通知區域，手機可繼續使用既有配對。用通知區域圖示或開始功能表可重新開啟視窗，或從通知區域選「結束遠端待命」。Windows 必須有已登入的一般桌面。剛開機停在登入畫面、鎖定畫面和 UAC 安全桌面由 Windows 管理。

Windows 更新完成後，從開始功能表開啟 **RemoteControl**，並在「進階設定 → 軟體更新」查看實際執行的版本。若之前直接從下載資料夾開啟免安裝版，請以開始功能表的捷徑開啟安裝版。

延伸桌面連線時，手機工具列會顯示目前的「螢幕 1 / 2」。按一下可在主螢幕和延伸螢幕之間切換，觸控會對應目前顯示的螢幕。拔除延伸螢幕時會自動回到可用螢幕。此功能支援 Windows、macOS 14 以上的安裝版，以及具備 RandR 1.5 的原生 X11。

捲動時會維持「畫面設定」選定的解析度與畫質。使用中繼且主機畫面已符合設定時，直接傳送主機擷取的 JPEG，減少重繪與壓縮造成的延遲。

遠端控制 Windows 時，可在工具列開啟「在 Windows 截圖」，選「儲存目前螢幕 PNG」將原始解析度的畫面存入被控電腦的「圖片 → 螢幕擷取畫面」，或選「開啟 Windows 截圖工具」框選範圍。外接鍵盤的截圖鍵或 `Ctrl + Alt + Shift + S` 會開啟 Windows 截圖工具，接著可在遠端畫面拖曳框選。如果三星系統攔下專用截圖鍵，可用上述組合鍵或浮動工具列開啟同一個 Windows 截圖工具。

## 在 Linux 啟動

在 Ubuntu／Debian 的 64 位元 x86 系統，下載 `RemoteControl-Linux-amd64.deb` 後以套件管理員開啟，或執行 `sudo apt install ./RemoteControl-Linux-amd64.deb`。從應用程式選單開啟 Uniway Remote 後，瀏覽器會開啟裝置列表，可使用同一套四碼配對和跨網路連線。分享及操作 Linux 整個桌面需要登入 X11 工作階段，例如登入頁面選擇「Ubuntu on Xorg」。Wayland 桌面可使用程式連到其他裝置。 [下載頁](https://github.com/blizzard-new/remote_control/releases/latest)

可在 Linux 桌面的終端機執行 `echo "$XDG_SESSION_TYPE"` 確認目前的工作階段。若顯示 `wayland`，先登出，在登入畫面的工作階段選單選擇 Xorg 或 X11（依桌面環境而定），再登入並從應用程式選單重新開啟 Uniway Remote。

**區網專用模式**可用 `.\RemoteControl-Windows-x64.exe --lan` 啟動。選擇這台電腦的區網 IPv4 位址；例如電腦是 `192.168.1.20`，平板就開啟 `https://192.168.1.20:8443/`。請保持啟動視窗開啟。[建置與下載](https://github.com/blizzard-new/remote_control/actions?query=workflow%3A%22Build+and+test%22)

**在 Mac 或其他電腦上從原始碼啟動**，請使用 Python 3.11 以上版本，在專案目錄執行以下指令。將範例 IP 換成被控制電腦的 Wi-Fi 或乙太網路 IPv4 位址。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python scripts/start_lan.py 192.168.1.20 --request-control
```

在 Mac 的「系統設定 → 隱私權與安全性」中，於「螢幕與系統音訊錄製」（部分版本稱為「螢幕錄製」）允許用來分享的瀏覽器，並於「輔助使用」允許實際啟動服務的程式，例如 Terminal、iTerm 或 Python。依 macOS 提示重新開啟程式再分享。Retina 的游標位置依畫面比例換算。

Windows PowerShell 可用以下指令從原始碼啟動。

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe scripts/start_lan.py 192.168.1.20
```

Linux 使用與 Mac 相同的 Python 指令，省略 `--request-control`。啟用原生 X11 輸入需要 `libX11`、`libXtst`、`libXrandr` 及 `xkbcomp`。

### 讓平板或另一台電腦連入

1. 首次啟動會產生專屬的區網 HTTPS 憑證。把啟動視窗指定的 **trusted-root.crt** 放到主機與觀看裝置上，核對顯示的 SHA-256 指紋後加入信任。Windows 可匯入「目前使用者 → 受信任的根憑證授權單位」，Mac 可在「鑰匙圈存取」中匯入並信任該根憑證，三星平板可在設定搜尋「安裝 CA 憑證」。私鑰 `server.key` 留在主機。若已有可信任的伺服器憑證，可改用下方的自訂啟動指令。
2. 在被控制的電腦開啟終端機顯示、含 `#host=` 的本機專用連結，選擇畫面並開始分享。其他裝置只需要觀看網址與分享頁上的連線碼。如果手機連不上，確認兩台裝置能互連且主機的防火牆允許區網連入 TCP 8443。
3. 在三星平板上，可用 Android App 的「連接電腦」開啟觀看網址；其他裝置可用瀏覽器。輸入裝置名稱及連線碼。在被控制的電腦按「允許觀看」或授予操作。每位觀看者都有獨立連線，可個別中斷；每次最多 16 個等待中或已核准的裝置，同時由一台裝置操作。
4. 操作時把游標放在遠端畫面上。Android App 可直接讀取三星鍵盤觸控板的水平與垂直捲動軸。若用 Chrome 則接收瀏覽器的滾輪事件，兩種方式都會保留細微滑動量。直接觸控時可單指拖曳、雙指捲動。在主機上停止分享或關閉分享分頁，會結束所有連線。

### 畫質、隱私與對外連線

- **桌面畫質**預設目標為 1080p / 60 fps，可分別選擇 540p 至 1440p 及 30、60 或 120 fps。觀看頁顯示實際影像尺寸，以及瀏覽器提供的實測幀率。編碼能力、來源畫面更新頻率、網路與觀看人數都會影響結果。來源支援時也能選擇分享音訊。
- **Windows 隱私模式**適用於單螢幕的一般桌面，需 Windows 10 2004 或更新版本。主機先授權該控制端使用隱私模式，再開啟本機黑色遮罩。請同時確認實體螢幕變暗、觀看端仍顯示持續更新的畫面。本機按 **Ctrl + Alt + Shift + F10** 可立即恢復。控制端斷線時服務會釋放按鍵並移除遮罩。鎖定、登入與 UAC 安全桌面另由 Windows 管理。Mac 與 Linux 目前提供遠端操作，隱私遮罩限 Windows。
- **跨網路**可使用讓雙方互通的私人 VPN，或以主機可達的 HTTPS/WSS 位址連線。受限 NAT 或企業網路可能需要自備 TURN 中繼；將 WebRTC 的 ICE 伺服器清單以 JSON 設定在 `REMOTE_ICE_SERVERS`，例如 `[{"urls":"turns:turn.example.com:5349","username":"使用者","credential":"短期憑證"}]`。開放 TURN 不能代替觀看端到 HTTPS 服務的可達性。每位觀看者各用一路 WebRTC，主機上傳用量會隨人數增加。
- **自行提供 TLS 憑證**可執行 `python -m server --bind 0.0.0.0 --port 8443 --cert chain.pem --key server.key`。若只在同一台電腦測試，可執行 `python -m server`，以主機專用連結與另一個瀏覽器分頁配對。

## 區網專用觀看模式

Android 8.0 以上可安裝[正式版 APK](https://github.com/blizzard-new/remote_control/releases/latest/download/RemoteControl-Android.apk)，或用 Android Studio 開啟 `android/` 建置。啟動 App、選擇分享品質並同意 Android 的系統提示，再在電腦瀏覽器輸入手機顯示的網址及配對碼。手機可從通知列隨時停止分享。連線支援同一 Wi-Fi 或已有路由的私人 VPN。詳見[配對、影像格式與安裝步驟](android/README.md)。

## 開發與驗證

桌面服務使用 Python、aiohttp 和系統原生輸入 API。網頁使用標準 WebRTC，無需打包 JavaScript。Android 使用 MediaProjection、前景服務與 Android Keystore。CI 在 Linux、Windows、macOS 測試桌面程式，並建置 Windows 主機執行檔及 Android 測試 APK。

```sh
python -m unittest discover -s tests -v
node --test tests/input.test.mjs android/tests/avc-player.test.mjs
python -m pip install playwright
python -m playwright install chromium
python -m unittest discover -s tests -p browser_smoke.py -v
cd android
./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
```

瀏覽器整合測試使用合成畫面，讓兩個觀看端透過真正的 WebRTC 解碼並驗證像素，再驗證控制端捲動、撤銷操作、另一台裝置繼續觀看及停止分享。實機驗收時，請用三星鍵盤觸控板在長網頁慢速垂直捲動、在寬表格水平捲動，並在主機開啟隱私模式後從旁確認實體螢幕的狀態。

此版本優先實作跨裝置觀看、桌面控制、多人連線與 Windows 隱私。DeskIn 的付費功能還包含虛擬顯示器、4:4:4 色彩、繪圖板、遊戲控制器與巨集等，本專案目前尚未提供這些功能。[DeskIn 個人版功能表](https://deskin.io/pricing/deskin-personal)
