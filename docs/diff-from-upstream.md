# 与上游的差异

上游指 [zhishile/codex-auth-helper](https://github.com/zhishile/codex-auth-helper)。

**本项目是重新实现的，不是 fork，也没有复制上游源码。** 只沿用了两样东西：

1. **产物格式** —— `auth.json` 的字段结构，以及合成 `id_token` 的声明集合。这是与 Codex 客户端对接的接口，必须一致，没有改动空间。
2. **整体思路** —— 用浏览器里已有的登录态生成 CLI 需要的凭证文件。

除此之外的代码、结构、界面、命令生成逻辑全部重写。

顺带一提：上游 README 挂着 MIT 徽章，但仓库里没有 `LICENSE` 文件。本项目自带 MIT 协议，署名给本项目作者。

---

## 行为差异

### 1. 取数：单通道 → 双通道

上游只请求 `https://chatgpt.com/api/auth/session`，拿不到 `accessToken` 就一律当成"未登录"。

本项目的 `lib/session.js` 同时探测 `__Secure-next-auth.session-token` Cookie，于是能区分两种完全不同的处境：

- **真的没登录** → 提示去登录；
- **已登录但接口挂了**（改版 / 被墙 / 非 200）→ 提示"凭证接口暂时不可用，稍后重试或刷新一次 ChatGPT 页面"。

这两种情况的正确处理方式不一样，混成一句话会让用户白白去重新登录。

Cookie 读取还处理了 NextAuth 对超长会话 Cookie 的分片：`__Secure-next-auth.session-token.0`、`.1` 依次拼接，最多探 4 片。

### 2. `refresh_token`：占位符 → 尽量补真实值

上游：`session.sessionToken || "placeholder"`，取不到就留一个字面量字符串。

本项目三级优先：会话 Cookie → 会话数据里的 `sessionToken` → 占位符。只有在两条路都没有时才退化，且此时自检会明确告警。

**但要诚实**：这仍然不是真正的 OAuth refresh_token。ChatGPT 的会话令牌不是 `auth.openai.com` 签发的，Codex 拿它去刷新大概率还是失败。这里改善的是"字段填了真实值而不是占位符"，不是"刷新能力被修好了"。

### 3. 导出通道：一条路 → 三级降级

| 级别 | 方式 | 触发条件 |
|---|---|---|
| 1 | `chrome.downloads` + `data:` URL | 默认。由 Service Worker 发起，popup 关掉也不中断 |
| 2 | 页面内 Blob + `<a download>` | 第 1 级报错时（例如策略禁用了 downloads API） |
| 3 | 只读文本框手动复制 | 前两级都挂 |

上游只有第 1 级。第 1 级被保留是因为它最稳（上游 1.6 万 star 的量级已经验证过），不是因为偷懒——但只有一条路，一旦它在某些环境下不可用，整个功能就死了。

### 4. 导出前自检（新增）

上游是"生成完直接下载"，用户拿去跑 Codex 失败了才知道有问题。

本项目在导出前跑 5 项检查，结果直接渲染在面板上：

- `accessToken` 是否存在、是否是合法 JWT、剩余多久（`< 1 小时` 黄色预警）
- `chatgpt_account_id` 是否拿到
- `refresh_token` 是否还是占位符
- `id_token` 为合成签名的固有说明
- 是否走了降级通道

### 5. 安装：路径提示 → 生成命令（新增）

上游给两行路径，用户自己 `cp`、自己 `chmod`。

本项目按系统生成完整命令，一键复制：

```powershell
# Windows
New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.codex" | Out-Null; Copy-Item "$env:USERPROFILE\Downloads\auth.json" "$env:USERPROFILE\.codex\auth.json" -Force; icacls "$env:USERPROFILE\.codex\auth.json" /inheritance:r /grant:r "$env:USERNAME:(F)" | Out-Null
```

```bash
# macOS / Linux
mkdir -p ~/.codex && cp ~/Downloads/auth.json ~/.codex/auth.json && chmod 600 ~/.codex/auth.json
```

权限收紧可以关掉（面板上的开关）。Windows 用 `icacls /inheritance:r` 断开继承再只授当前用户，比 `chmod 600` 语义上更贴切。

更省事的一条路：面板能直接**下载安装脚本**（`install-auth.cmd` / `install-auth.sh`）。脚本先找自身同目录的 `auth.json`，找不到再回退 Downloads —— 两者通常都躺在下载目录里，所以 **Windows 双击即完成安装**，不用开终端、不用改路径。脚本内部有源文件缺失与复制失败的明确报错，Windows 版每条退出路径都 `pause`，双击后能看到结果而不是窗口一闪而过。这是上游完全没有的形态。

### 6. 多账号（新增）

上游没有这个概念，多账号只能靠用户自己改名、自己记路径。

本项目：`auth.<标签>.json` 命名 → 存入 `~/.codex/accounts/` → 提供切换命令和列举命令。标签走白名单净化（只允许 `[a-zA-Z0-9._-]`），`../`、`\`、`:` 一律挡掉，不会逃出 accounts 目录。

### 7. 界面

- 深色 / 浅色 / 跟随系统三态，上游固定深色；
- 中英双语，上游只有中文；
- 侧边栏常驻面板，token 倒计时不用反复点开 popup；
- 右键菜单 + 快捷键（`Alt+Shift+A` / `Alt+Shift+E`）两个无界面入口，靠工具栏徽标给回执。

### 8. 权限

上游必需 `downloads` + `https://chatgpt.com/`。

本项目多了 `cookies`，但放在 `optional_permissions` 里**默认关闭**——接口通道正常时根本不需要它。另外 `host_permissions` 收窄成 `https://chatgpt.com/*`。

---

## 刻意保持一致的地方

合成 `id_token` 的声明集合**一个字都没加**。上游用的是：

```json
{
  "iat": …,
  "exp": …,
  "https://api.openai.com/auth": {
    "chatgpt_account_id": "…",
    "chatgpt_plan_type": "…",
    "chatgpt_user_id": "…",
    "user_id": "…"
  },
  "email": "…"
}
```

开发中一度考虑补上 `iss` / `aud` 让它"看起来更像真的 id_token"。最后没做：Codex 只从这段读账户信息，多一个自造的 claim 就多一分被客户端校验拒绝的风险，收益为零。兼容性优先于表现力。

---

## 上游没有、本项目也没能解决的问题

以下三条是方案固有的，不是实现质量问题：

1. `/api/auth/session` 是未公开接口，随时可能变。
2. `id_token` 是 `alg:none` 合成签名，Codex 加校验即失效。
3. 拿不到真正的 OAuth refresh_token，token 过期必须重新导出。

任何声称"彻底解决"的说法都不成立。
