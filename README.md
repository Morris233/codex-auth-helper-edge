# Codex Auth Helper · Edge 版

在本地把已登录的 ChatGPT 会话转换成 Codex 能直接读取的 `auth.json`，省掉一条本来要走的手机号验证。

这是给 **Microsoft Edge** 做的版本（Chromium 系浏览器通用），灵感来自 [zhishile/codex-auth-helper](https://github.com/zhishile/codex-auth-helper)，但代码是重新写的，不是 fork，也没有复制上游源码。差异见 [docs/diff-from-upstream.md](docs/diff-from-upstream.md)。

> **先说清楚**：所有处理都在你的浏览器里完成。没有第三方服务器，没有上传接口，`auth.json` 不会离开这台机器。

---

## 这个版本和原版有什么不一样

| | 上游版本 | 本项目 |
|---|---|---|
| 取数 | 只调 `chatgpt.com/api/auth/session` | 接口为主，Cookie 兜底（含 `.0/.1` 分片拼接） |
| 接口挂掉时 | 和"未登录"报同一句话 | 单独区分"已登录但接口不可用"，并给出对应操作 |
| `refresh_token` | 取不到就写死 `"placeholder"` | 先补会话 Cookie，仍取不到才退回占位符，且界面会告警 |
| 导出通道 | 只有 `downloads` + `data:` URL | 三级降级：downloads → 页面内 Blob → 手动复制 |
| 导出前检查 | 无 | 5 项凭证自检，问题在导出前就红字提示 |
| 安装方式 | 给两行路径，自己找目录、自己 cp、自己 chmod | 按系统生成整条命令，另可下载**双击即装**的安装脚本 |
| 多账号 | 无 | `auth.<标签>.json` + `accounts/` 目录 + 切换命令 |
| 界面 | 固定深色 | 深色 / 浅色 / 跟随系统，中英双语 |
| 侧边栏 | 无 | Edge 侧边栏常驻面板，倒计时不用反复点开 |
| 入口 | 点图标 | 图标 / 侧边栏 / 右键菜单 / 快捷键 |
| Chrome 也能装 | 是 | 是（Chromium 内核通吃） |

---

## 安装

### Edge

1. 下载本仓库（`Code` → `Download ZIP`，或 `git clone`）。
2. 地址栏输入 `edge://extensions/` 回车。
3. 左下角打开 **开发人员模式**。
4. 点 **加载解压缩的扩展**，选择仓库里的 **`extension`** 目录（包含 `manifest.json` 的那一层，不是仓库根目录）。
5. 在工具栏的扩展菜单里把 **Codex 认证助手 Edge 版** 固定出来。

### Chrome

同样步骤，地址换成 `chrome://extensions/`。

> 商店上架暂未做。涉及凭证导出的扩展在 Edge Add-ons 的审核会非常严，被拒概率不低，所以先走 GitHub 分发。

---

## 使用

1. 用这个浏览器登录 <https://chatgpt.com/>，确认能正常聊天。
2. 点扩展图标（或按 `Alt+Shift+A`）。面板会自动读本地会话，显示昵称、邮箱、订阅、有效期和实时倒计时。
3. 看一遍 **凭证自检**，确认没有红项。
4. 点 **导出 auth.json**，浏览器会把文件下载到默认下载目录。
5. 在 **安装到 Codex** 区域选好自己的系统，然后挑一种方式落地：

   - **下载一键安装脚本**（推荐，少两步）：产出 `install-auth.cmd`（Windows）/ `install-auth.sh`（macOS / Linux）。脚本先找自己同目录的 `auth.json`，找不到再回退 Downloads —— 两者通常都在下载目录，所以 **Windows 双击就跑**；macOS / Linux 用 `bash install-auth.sh`。它自己建目录、复制文件、收紧权限，找不到源文件会明确告诉你去哪找。
   - **复制安装命令**：粘到终端执行。命令按你的系统生成，含 `chmod 600` / `icacls` 断开继承。

6. **完全退出 Codex**（含系统托盘 / 菜单栏图标）再重新打开。桌面版不彻底退出，不会重新读取凭证 —— 这是最容易忽略的一步。

想更省事的话：`Alt+Shift+E` 直接导出，或者在 chatgpt.com 页面右键选 **导出 auth.json**。这两种入口没有界面反馈，靠工具栏图标上的 `OK` / `!!` 徽标告诉你结果。

### 多账号

把 **Mode** 切到 `Multi-account`，填一个标签（比如 `work`）：

- 导出的文件名变成 `auth.work.json`，不会互相覆盖；
- 安装命令会把文件放进 `~/.codex/accounts/work.json`；
- 面板会多出一条 **切换命令**，执行它就切到该账号；
- 列出现有账号：

  ```bash
  # macOS / Linux
  ls -1 ~/.codex/accounts
  ```

  ```powershell
  # Windows
  Get-ChildItem "$env:USERPROFILE\.codex\accounts" -Filter *.json -Name
  ```

标签只影响文件名和目录名，不会写进凭证内容。所有非法字符（`/`、`\`、`..`、`:`）会被白名单过滤掉，避免路径穿越。

---

## 权限

| 权限 | 用途 | 能否关闭 |
|---|---|---|
| `downloads` | 保存 `auth.json` | 否（核心功能） |
| `storage` | 只存主题 / 导出模式 / 系统这几项偏好，**不存凭证** | 否 |
| `sidePanel` | 侧边栏面板 | 否 |
| `contextMenus` | 页面右键导出 | 否 |
| `clipboardWrite` | 复制命令与 JSON | 否 |
| `cookies` | **可选**，默认关闭。只用于读 `__Secure-next-auth.session-token` | **是**。接口通道正常时完全不需要它 |
| `host_permissions: https://chatgpt.com/*` | 读取本地会话 | 否 |

`cookies` 故意放在 `optional_permissions` 里：默认不申请，安装时的风险提示更干净；只有当你确实需要兜底通道（或想避免 `refresh_token` 退化成占位符）时，面板上那个按钮才会触发申请。

---

## 已知限制

这几条不是实现问题，是方案本身绕不过去的：

1. **`/api/auth/session` 是未公开接口。** OpenAI 侧一改版就可能失效。
2. **`id_token` 是本地合成的。** 它用 `alg:none`、签名段写死 `synthetic`，只是把 Codex 需要读取的账户信息塞进声明里。Codex 客户端哪天加上签名校验，这条路立刻断。
3. **`refresh_token` 不是真正的 OAuth refresh_token。** 真正的那个只能从 `auth.openai.com` 的验证流程拿，而那个流程正是要绕开的东西。所以它写的是 ChatGPT 会话令牌，token 过期后**必须重新导出一次**。面板的倒计时和 `剩余 < 1 小时` 的黄色预警就是为这件事准备的。
4. **没有端到端验证过真实鉴权。** 开发环境没有可用的登录态，能验证的是：扩展正常加载、各状态渲染正确、`auth.json` 结构与 JWT 段严格符合 Codex 规范（152 项单测覆盖）、异常分支全部走到、生成的安装脚本在临时目录里真实跑通（四个场景）。真实能不能过，需要在 Edge 里点一次。
5. **Side Panel 需要 Edge / Chrome 116+。** Manifest 里写了 `minimum_chrome_version: 116`。
6. **账号若已被更早的安全校验拦住，本方案无效。** 有些账号一打开 Codex 就被要求 WhatsApp / 短信验证 —— 此时它还没走到读取本地凭证那一步，`auth.json` 根本没有机会生效。这种情况换配置、换 JSON、换浏览器都没用，别在这上面耗时间。

---

## 风险声明

这套做法是"浏览器已经登录成功了，那就让 Codex 复用这份凭证"，它**可能触碰 OpenAI 的服务条款**，属于使用者自担风险的操作。

再重复一次本项目的边界：**你的账号、你的机器、全程纯本地、零上传。** 我不替你规避风险，但也不会让任何数据离开浏览器。请自行判断是否使用。

---

## 开发

```bash
# 单元测试（152 项断言，零依赖）
node scripts/test.mjs

# 重新生成图标（16 / 48 / 128）
node scripts/make-icons.mjs
```

图标是纯 Node 用有符号距离场 + 4×4 超采样光栅化、再手写 PNG chunk 生成的，不依赖 canvas / sharp 这类原生包。

### 目录结构

```
extension/
├── manifest.json          # MV3 清单
├── background.js          # Service Worker：唯一接触 downloads / permissions 的地方
├── lib/
│   ├── env.js             # 环境适配、Promise 化、i18n 取词
│   ├── session.js         # 双通道取数（接口 + Cookie）
│   ├── auth-builder.js    # 纯函数核心：JWT 编码、auth.json 组装、自检、文件名净化
│   ├── installer.js       # 纯函数：安装命令 / 安装脚本 / 切换 / 列举
│   ├── transfer.js        # 三级降级导出
│   └── panel.js           # popup 与侧边栏共用界面控制器
├── panel/
│   ├── popup.html         # 空壳，只挂 boot.js
│   ├── sidepanel.html     # 同上
│   ├── boot.js
│   └── panel.css
├── _locales/zh_CN, en/    # 双语词条
└── icons/
```

设计上有两条刻意为之的线：

- **`lib/auth-builder.js` 和 `lib/installer.js` 是零依赖纯函数**，不碰 `chrome.*`、不碰 DOM，所以浏览器和 Node 跑的是同一份代码，测试也就是真的在测线上逻辑。
- **两个入口的 HTML 壳完全一样**，靠 `boot.js` 里的路径判断上下文，界面结构只维护一份。

单测里还包含一组工程完整性断言：manifest 引用的每个路径是否真实存在、双语文案键是否一一对齐、词条里是否残留了 Chrome 不支持的 `$NAME$` 占位符、界面引用的词条是否都有定义。改文案或挪文件时这些会直接报错。

---

## License

MIT，见 [LICENSE](LICENSE)。
