# 在 Uniway 裡登入 Windows 家用版

平板、手機或另一台電腦可以直接在 Uniway 裡看見 Windows 登入畫面、用鍵盤輸入密碼，再接回已配對的桌面。登入時使用隨 App 附上的 [noVNC 1.7.0](../web/vendor/novnc/README.md)。不需 Google 帳號或切換到第三方遠端桌面 App。

**需要先在主機設定一次。** Windows 在使用者登入前還沒有啟動一般版 Uniway。這時要由支援登入畫面的 Windows VNC 服務提供畫面，再經由你管理的私有加密 WebSocket（WSS）閘道傳給 Uniway。原有四碼和配對網址無法取代這項服務。

## 第一次設定

1. 在 Windows 安裝 Uniway，開啟一次，讓平板完成配對並允許操作。保留 Windows「設定 → 應用程式 → 啟動」裡的 Uniway 啟動項目。
2. 在 Windows 以管理員身分安裝 [TightVNC Server](https://www.tightvnc.com/download.php)。選擇註冊為 Windows 服務並設成自動啟動。設定獨立且隨機的主要控制密碼，另設管理密碼。傳統 VNC 密碼只使用前 8 個字元，絕對不要重用 Windows 密碼。請停用不需要的檔案傳輸及 Web 存取。
3. 在 TightVNC **服務模式**設定中開啟本機回送連線（Allow loopback connections），並且只允許本機（Allow only loopback connections）。不要新增公網防火牆例外或路由器轉送。若服務設定為中斷連線時鎖定電腦，接回 Uniway 時可能會再鎖定，請依組織安全政策確認。
4. 於 Windows 的 Uniway「進階設定 → 開機與鎖定登入」按「重新檢查」。這裡檢查 TightVNC 服務與目前 Windows 帳號的啟動登錄，無法驗證服務密碼、登入桌面支援或閘道可用性。
5. 若已有私人網路內的 WSS 閘道可連到這台電腦的 VNC，直接跳到下方的平板操作。否則參考下一節。每台 Windows 電腦使用獨立的閘道網址。

## 一種私有閘道配置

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

## 從平板或另一台電腦登入

1. 在 Uniway「裝置列表」選取該台 Windows 電腦，按「開機與解鎖」。一般配對狀態顯示「離線」時也能開啟。
2. 首次輸入自己的 WSS 閘道網址，按「連接登入畫面」。核對閘道主機名稱，在驗證欄輸入 **VNC 專用密碼**。驗證成功後只會記住這台電腦的閘道網址。之後可在驗證畫面選「更改閘道 → 忘記網址」。
3. 看見 Windows 畫面後，點一下畫面，視需要按 Ctrl + Alt + Del。選擇原本配對的 Windows 使用者，點密碼欄，用實體鍵盤或工具列的「鍵盤」在 Windows 輸入登入密碼，再按 Enter。登入階段不會同步剪貼簿。
4. 登入完成後按「接回 Uniway」。App 會結束 VNC 連線，等候原來的主機上線，重新核對配對後使用原本的權限連線。設定欄位後切到背景會關閉登入連線。登入畫面有 5 分鐘的使用時限，接回桌面最多等候 5 分鐘。

**離開電腦前請做兩次測試。** 先按 Win+L 試著遠端解鎖，再重新開機，留在首次登入畫面，從平板用另一個網路測試。此功能無法喚醒完全關機的電腦、跳過驗證、解開開機前的 BitLocker 或 Intel Mac FileVault。不同版本的 VNC 服務、企業登入政策和 Ctrl + Alt + Del 支援都可能影響結果。

## 停用

在 Uniway 移除配對會刪除本機的閘道網址。VNC 與 VPN 的授權獨立管理。若要撤銷存取，請同時移除該 VPN 裝置的權限、停止或移除閘道排程、停用對應的 Serve 連接埠及停用 VNC 服務。若控制端遺失，另請更換 VNC 專用密碼。
