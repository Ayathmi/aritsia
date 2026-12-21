# Aritsia · Premiere Pro

中文说明见下方。Windows and macOS with a Premiere Pro build that supports CEP 11 or later (Premiere Pro 15.4+). Adobe automation must be enabled in Aritsia.

## Install

Close Premiere Pro. If this folder contains a signed `Aritsia.zxp`, install it with [Adobe UPIA](https://helpx.adobe.com/creative-cloud/apps/integration-with-other-apps/manage-plugins/install-plugins-using-upia-tool.html). Otherwise build the package first. Use the full path to your ZXP.

Windows PowerShell

```powershell
& "C:\Program Files\Common Files\Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe" /install "C:\path\to\Aritsia.zxp"
```

macOS Terminal

```bash
"/Library/Application Support/Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent/UnifiedPluginInstallerAgent.app/Contents/macOS/UnifiedPluginInstallerAgent" --install "/path/to/Aritsia.zxp"
```

## Pair

1. Open **Window → Extensions → Aritsia** in Premiere Pro. Keep this panel open.
2. Ask Aritsia to perform a Premiere Pro operation. Enter the displayed secret code in the panel. Click **Pair**, then **Continue** in Aritsia. Pairing allows this client to run ExtendScript in this Premiere Pro host.
3. Select **Disconnect** to revoke access. Pair again after restarting Aritsia or closing the panel. If a request timed out, inspect Premiere Pro before retrying. An operation already handed to the host may still finish.

The code stays in memory. Local IPC uses a Windows named pipe or a macOS Unix socket. Both ends authenticate each request with fresh challenges. No TCP listener or Adobe debug mode is required.

## Build the panel

Run from this folder with Node.js and [Adobe ZXPSignCmd](https://github.com/Adobe-CEP/CEP-Resources/tree/master/ZXPSignCMD) on the PATH or set `ZXPSIGNCMD` to the executable path.

- For a local build, run `node package.mjs --local`. This creates a self-signed package and deletes the temporary certificate. Adobe may prompt for approval of an unverified publisher.
- For distribution, provide `ARITSIA_CEP_P12` (certificate path outside the project) and `ARITSIA_CEP_PASSWORD` through the build environment. Run `node package.mjs --release` before packaging Aritsia. Electron Builder includes the generated ZXP on Windows and macOS.
- To use a writable destination outside this folder, pass the full output filename as a final argument. Both modes call Adobe's signature verification tool. See [Adobe's packaging guide](https://github.com/Adobe-CEP/Getting-Started-guides/blob/master/Package%20Distribute%20Install/readme.md).

## 安装与配对

需要 Windows 或 macOS，以及支持 CEP 11 或更高版本的 Premiere Pro（15.4 起）。先在 Aritsia 扩展设置中启用 Adobe 自动化。

1. 关闭 Premiere Pro。若当前文件夹没有 `Aritsia.zxp`，先安装 Node.js 并下载上方 Adobe ZXPSignCmd，将其加入 PATH 或将 `ZXPSIGNCMD` 指向可执行文件。在本目录运行 `node package.mjs --local` 生成本地自签名安装包。目录只读时，请在命令末尾附加可写位置的完整 ZXP 输出路径。Adobe 可能提示发布者未验证。
2. 按上方系统对应的 UPIA 命令安装，替换为安装包的实际路径。打开 Premiere Pro 的「窗口 → 扩展 → Aritsia」，保持此面板开启。
3. 首次操作 Premiere Pro 时，将 Aritsia 弹窗中的配对码输入面板，点击「配对」。面板显示已连接后，在 Aritsia 中继续。配对期间，客户端可以在当前 Premiere Pro 主机中执行脚本，请保密配对码。
4. 点击「断开连接」撤销访问。重启客户端或关闭面板后需要重新配对。操作超时时，请先检查 Premiere Pro 当前状态，已提交的脚本可能仍在执行。

面板通过本机命名管道或 Unix 套接字通信，逐次验证双方身份。配对码仅保存在内存中，无需打开 Adobe 调试模式。

[Adobe PProPanel sample](https://github.com/Adobe-CEP/Samples/blob/master/PProPanel/CSXS/manifest.xml) · [CEP cookbook](https://github.com/Adobe-CEP/CEP-Resources/blob/master/CEP_12.x/Documentation/CEP%2012%20HTML%20Extension%20Cookbook.md) · [Adobe evalScript API](https://github.com/Adobe-CEP/CEP-Resources/blob/master/CEP_12.x/CSInterface.js)
