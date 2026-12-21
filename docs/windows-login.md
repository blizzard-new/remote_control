# 從 Uniway 解鎖 Windows 家用版

## 已登入，按 Win＋L 後鎖定

從 0.5.24 起，平板按「遠端控制」就能看到指定電腦傳來的 Windows 鎖定畫面。第一次要在 Windows 設定一次。兩端都須更新。平板不需要設定網址、安裝其他 App 或另辦帳號。若只看見「Windows 已鎖定」，請檢查以下步驟。

1. 在電腦前確認這台平板曾經配對並獲准控制本機。結束所有遠端連線，讓電腦保持喚醒。
2. 在電腦開啟 **Uniway → 進階設定 → 鎖定畫面 → 開啟安裝精靈**。Uniway 下載並核對 [TightVNC 官方安裝包](https://www.tightvnc.com/) 2.8.91 x64 的 SHA-256，然後啟動獨立安裝精靈。照提示閱讀授權並確認 Windows 的管理員提示。選 Server、保留「Register TightVNC Server as a system service」，不要勾選「Add exception to Windows Firewall」或允許模擬 Ctrl+Alt+Del。
3. 在安裝精靈設定兩組獨立密碼。主要控制密碼請使用密碼管理員產生的隨機 8 個半形英數及符號，管理密碼請另外產生。傳統 VNC 只使用前 8 個字元。**這兩組都是元件密碼，絕對不要用 Windows 密碼或 PIN。**
4. 回到 Uniway，按「重新檢查」。若提示設定本機連線，開啟 TightVNC 的 Server Configuration（Service Mode），在 Access Control 同時啟用 Allow loopback connections 和 Allow only loopback connections，關閉 Web Access 與 File Transfers，保留密碼驗證、通知區域圖示與遠端輸入。套用後重新檢查。這個方式只允許本機服務，不需要路由器轉發或開啟對外連接埠。
5. 在「允許解鎖的裝置」選取你的平板，輸入剛設定的 **元件控制密碼**，按「驗證並允許此裝置解鎖」。驗證成功後，只在這個 Windows 使用者的認證管理員儲存該裝置專用的授權。每台控制端須分別開通。
6. 按 Win＋L 測試。在平板選「裝置列表 → 該電腦 → 遠端控制」。輕觸電腦畫面或按「顯示登入欄」。確認 Windows 顯示正確帳號及 PIN 欄，才用旁邊的數字鍵或實體鍵盤逐鍵輸入。可用刪除與 Enter，解鎖後自動回桌面。若 Windows 沒提供 PIN 選項，請先在本機檢查 Windows Hello。

一般畫面、輸入與剪貼簿在鎖定時暫停。只有已被指定的配對控制端能透過既有加密通道收取登入畫面，傳送點擊、數字、空白、刪除與 Enter。沒有 Uniway 的 PIN 表單，不會儲存 PIN 或利用剪貼簿。登入操作最多 5 分鐘。將控制端切到背景會結束這次登入連線。只允許觀看、尚未配對、非目前使用者的主控台及不明鎖定狀態均無法使用此功能。

要撤銷，先結束連線，再於 Windows 的相同位置選取裝置按「取消此裝置的解鎖權限」，或直接解除配對。若不再使用，請從 Windows「已安裝的應用程式」移除 TightVNC。它是獨立的系統服務，移除 Uniway 不會移除它。共用電腦請先取得管理員同意。

## 重開機後還沒登入

一般版 Uniway 於使用者登入後啟動。**上面的設定不能直接處理重新開機後的首次登入**。若沒有另設以下私人閘道，請先在電腦前登入。鎖定、登出、關機和睡眠是不同狀態。Windows 家用版也不提供內建 RDP 主機。

### 進階選項：已管理的私人登入閘道

此選項沿用 [noVNC 1.7.0](../web/vendor/novnc/README.md)。只有要在剛開機時連線、且已安排可在登入前運作的服務，才需進行以下設定。

### 設定外部服務

1. 在 Windows 安裝 Uniway，開啟一次，讓平板完成配對並允許操作。保留 Windows「設定 → 應用程式 → 啟動」裡的 Uniway 啟動項目。
2. 若尚未安裝，請在 Windows 以管理員身分安裝 [TightVNC Server](https://www.tightvnc.com/download.php)。選擇註冊為 Windows 服務並設成自動啟動。設定獨立且隨機的主要控制密碼，另設管理密碼。傳統 VNC 密碼只使用前 8 個字元，絕對不要重用 Windows 密碼。請停用不需要的檔案傳輸及 Web 存取。
3. 在 TightVNC **服務模式**設定中開啟本機回送連線（Allow loopback connections），並且只允許本機（Allow only loopback connections）。不要新增公網防火牆例外或路由器轉送。若服務設定為中斷連線時鎖定電腦，接回 Uniway 時可能會再鎖定，請依組織安全政策確認。
4. 於 Windows 的 Uniway「進階設定 → 鎖定畫面」按「重新檢查」。這裡檢查 TightVNC 服務與目前 Windows 帳號的啟動登錄，無法驗證服務密碼、登入桌面支援或閘道可用性。
5. 若已有私人網路內的 WSS 閘道可連到這台電腦的 VNC，直接跳到下方的平板操作。否則參考下一節。每台 Windows 電腦使用獨立的閘道網址。

### 一種私有閘道配置

以下範例使用 [websockify](https://github.com/novnc/websockify) 和 [Tailscale Serve](https://tailscale.com/kb/1242/tailscale-serve)，也可以使用自有 VPN 與有受信任 TLS 憑證的相容閘道。這些元件需另外安裝。Tailscale 需要帳號，可使用支援的非 Google 登入方式。安裝後讓 VPN 在背景保持連線。

- 把 Windows 與控制端加入同一個私人網路，只授權指定的控制端連到該主機的 TCP 9443。在 Windows 啟用 Tailscale 的 **Run unattended**，並依官方指示啟用 HTTPS 憑證。不要啟用 Funnel。
- 在 Windows 安裝 Python 3。在 PowerShell 執行以下指令。這個範例將 VNC 與 WebSocket 都限制在本機，對外只透過私人網路的 HTTPS 服務。

~~~powershell
py -3 -m venv "$env:LOCALAPPDATA\UniwayGateway"
$python = "$env:LOCALAPPDATA\UniwayGateway\Scripts\python.exe"
& $python -m pip install "websockify==0.13.0"
& $python -m websockify 127.0.0.1:6080 127.0.0.1:5900
~~~

保留此視窗進行第一次測試。另開 PowerShell 確認 9443 沒有既有用途，再開啟私人 HTTPS 服務。

~~~powershell
tailscale serve status
tailscale serve --bg --https=9443 http://127.0.0.1:6080
tailscale serve status
~~~

若輸出為 `https://labpc.example.ts.net:9443`，請在 Uniway 輸入 `wss://labpc.example.ts.net:9443/websockify`。將主機名稱換成自己的，保留連接埠。請勿加上帳密或網址參數。

試連成功後，在第一個視窗按 Ctrl+C 結束測試。若要讓閘道在登入前就能運作，請在 Windows「工作排程器」建立名為「Uniway 私有登入閘道」的工作。使用自己的標準使用者權限，選擇「不論使用者登入與否均執行」，不勾選「以最高權限執行」。本機專用工作可選「不要儲存密碼」。使用實際完整路徑，勿使用系統管理員或 SYSTEM 執行個人目錄中的程式。

| 欄位 | 值 |
|---|---|
| 觸發程序 | 啟動時 |
| 動作 | 啟動程式 |
| 程式 | 第一個視窗執行 `Write-Output $python` 顯示的完整 python.exe 路徑 |
| 新增引數 | `-m websockify 127.0.0.1:6080 127.0.0.1:5900` |
| 設定 | 取消工作執行時間上限，失敗時重新啟動，已有執行個體時不要啟動第二個 |

先手動執行該工作驗證，接著再測試重新開機。若登入前沒有網路或使用者設定檔在登入前無法存取，請由管理員配置受管的私有閘道。不要把 5900 或 6080 開到網際網路。

### 從平板或另一台電腦登入

1. 在 Uniway「裝置列表」選取該台 Windows 電腦，按「進階連線方式 → 使用自備的登入閘道」。一般配對狀態顯示「離線」時也能開啟。
2. 首次輸入自己的 WSS 閘道網址，按「連接登入畫面」。核對閘道主機名稱，在驗證欄輸入 **VNC 專用密碼**。驗證成功後只會記住這台電腦的閘道網址。之後可在驗證畫面選「更改閘道 → 忘記網址」。
3. 看見 Windows 畫面後，點一下畫面，視需要按 Ctrl + Alt + Del。選擇原本配對的 Windows 使用者，點密碼欄，用實體鍵盤或工具列的「鍵盤」在 Windows 輸入登入密碼，再按 Enter。登入階段不會同步剪貼簿。
4. 登入完成後按「接回 Uniway」。App 會結束 VNC 連線，等候原來的主機上線，重新核對配對後使用原本的權限連線。設定欄位後切到背景會關閉登入連線。登入畫面有 5 分鐘的使用時限，接回桌面最多等候 5 分鐘。

**離開電腦前請做兩次測試。** 先按 Win+L 試著遠端解鎖，再重新開機，留在首次登入畫面，從平板用另一個網路測試。此功能無法喚醒完全關機的電腦、跳過驗證、解開開機前的 BitLocker 或 Intel Mac FileVault。不同版本的 VNC 服務、企業登入政策和 Ctrl + Alt + Del 支援都可能影響結果。

### 停用私人閘道

在 Uniway 移除配對會刪除本機的閘道網址。VNC 與 VPN 的授權獨立管理。若要撤銷存取，請同時移除該 VPN 裝置的權限、停止或移除閘道排程、停用對應的 Serve 連接埠及停用 VNC 服務。若控制端遺失，另請更換 VNC 專用密碼。
