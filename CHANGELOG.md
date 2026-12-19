# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/) 的格式。

## [1.2.0] - 2026-12-20（已发布）

### 隐私与防护

- 弹窗与侧边栏不再自动请求会话或远程头像。身份信息和多账号路径默认遮挡，主动显示 30 秒后或失焦时再次遮挡。
- 增加清除预览、清空本地偏好和撤销 Cookie 权限的入口。敏感操作显式确认，手动文本关闭、失焦或超时后清空。
- 快捷键和右键导出要求选择保存位置。取消另存为后不再自动回退，普通下载失败时需再次确认。
- 后台只接受本扩展两个面板发来的已知操作。缩减响应字段、移除原始错误回显，收紧内容安全策略。未新增权限。
- 修复未知有效期被显示为长期有效、隐藏元素被布局样式重新显示、剪贴板异常后临时节点未清理等问题。

### 开发与文档

- 增加静态检查、离线防护测试和本地敏感文件忽略规则。更新中英文风险说明与[数据处理文档](docs/privacy.md)。
- 保留已有会话读取、凭证构造和安装脚本生成实现。以下历史记录描述各版本当时的行为。

## [1.1.0] - 2026-09-21

### 新增

- **一键安装脚本**：面板新增「下载一键安装脚本」，直接产出 `install-auth.cmd`（Windows）/ `install-auth.sh`（macOS / Linux）。脚本先找自身同目录的 `auth.json`，找不到再回退 Downloads —— 两者通常都躺在下载目录里，所以 **Windows 双击即完成安装**，不用开终端、不用改路径。脚本自带建目录、复制、权限收紧，源文件缺失与复制失败都有明确报错；Windows 版每条退出路径都 `pause`，避免窗口一闪而过看不到结果。
- 安装提示补充：提醒**完全退出 Codex（含系统托盘 / 菜单栏图标）**再重新打开 —— 桌面版不彻底退出不会重新读取凭证。

### 变更

- `lib/transfer.js` 的两个下载函数支持自定义 MIME 类型，脚本以 `text/plain` 落地。
- 单测由 117 项扩到 **152 项断言**，新增安装脚本的双平台输出、harden 开关、多账号路径、恶意标签、脚本名净化等分支。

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
