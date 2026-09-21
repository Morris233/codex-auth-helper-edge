# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/) 的格式。

## [1.0.0] - 2026-09-21

首个版本。

### 新增

- **双通道取数**：`chatgpt.com/api/auth/session` 为主，`__Secure-next-auth.session-token` Cookie 兜底（含 `.0/.1` 分片拼接），能区分"未登录"与"已登录但接口不可用"。
- **三级降级导出**：`chrome.downloads` + `data:` URL → 页面内 Blob → 只读文本框手动复制。
- **导出前凭证自检**：5 项检查（token 存在性与剩余时长、account_id、refresh_token 来源、合成签名说明、是否走降级通道），结果直接渲染在面板。
- **一键安装命令**：按系统生成 Windows PowerShell / macOS / Linux 完整命令，一键复制，含权限收紧（`icacls /inheritance:r` / `chmod 600`），可关闭。
- **多账号管理**：`auth.<标签>.json` 命名、`~/.codex/accounts/` 目录、切换命令与列举命令。标签走白名单净化。
- **Edge 侧边栏面板**：`chrome.sidePanel` 常驻面板，token 倒计时无需反复点开 popup。
- **深浅主题三态**：跟随系统 / 强制浅色 / 强制深色，偏好存 `chrome.storage.local`。
- **中英双语**：`_locales` 全量词条，界面文案走 `chrome.i18n`。
- **无界面入口**：chatgpt.com 页面右键菜单导出、`Alt+Shift+A` 打开面板、`Alt+Shift+E` 直接导出，结果由工具栏徽标（`OK` / `!!`）反馈。
- **脱敏诊断面板**：接口状态、token 形态、Cookie 权限、refresh_token 来源、截断的 account_id。
- **零依赖图标生成**：`scripts/make-icons.mjs` 用 SDF + 4×4 超采样光栅化并手写 PNG chunk，不依赖 canvas / sharp。
- **117 项断言单测**：覆盖 JWT 编码往返、auth.json 结构、refresh_token 优先级、过期解析、自检分支、文件名净化与路径穿越、跨平台命令生成，以及工程完整性（manifest 引用存在性、双语文案键对齐、Chrome 占位符合法性、界面词条定义完整）。

### 安全

- `cookies` 权限放入 `optional_permissions`，默认关闭。
- 凭证不写入 `localStorage`，不写入 `chrome.storage`，只存在于内存。
- 头像 URL 仅接受 `https://`，其余一律丢弃。
- 所有来自 ChatGPT 的字段只经 `textContent` 写入，不拼接进 `innerHTML`。
- 账号标签白名单净化，杜绝下载文件名与安装路径的目录穿越。
- 无任何外部 CDN、远程脚本或第三方请求。

### 已知限制

- `/api/auth/session` 为未公开接口，上游改版即可能失效。
- `id_token` 为 `alg:none` 合成签名，Codex 侧加强校验即失效。
- `refresh_token` 为 ChatGPT 会话令牌而非 OAuth refresh_token，token 过期后必须重新导出。
- 未在真实登录态下做过端到端鉴权验证。
