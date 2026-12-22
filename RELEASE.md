# Dot Bridge v0.3.0-beta.1

## 首个 Windows 公开测试版

让你通过自己的私人站点，在电脑上与已有的 Dot 测试文字收发。其他平台需要自行配置适配器。只在可信的个人 Windows 电脑上试用，避免敏感消息。

1. 完整解压 Windows ZIP，双击「从这里开始.html」。演示无需安装，示例指令请勿执行。
2. 正式运行需要 Windows PowerShell 和 Node.js 24+。首次连接由具备私人 Sites、插件与事件权限的账户配合本机 Codex 完成。先核对费用和共享额度，以账户当前说明为准。成本不明时停止。
3. 可选「创建桌面快捷方式.cmd」。若脚本宿主不可用或快捷方式失败，双击「启动 Dot Bridge.cmd」并保留终端，无需更改安全设置。关闭网页不等于退出，请使用「退出面板」。
4. 已有设备先核对原站点。地址不一致时停止，不会自动改配。不要删除待核对记录。出现问题时只反馈版本、步骤和脱敏提示，勿提交密钥、编号、消息或配置文件。

此版通过本地离线回归。无黑窗原型曾在 Windows 上手动体验。正式快捷方式的日常启动、真实授权弹窗、设备凭据存取和站点至 Dot 的完整流程仍待本版实测。仅有模拟记录的项目不能视为真实服务验收。

## Windows public beta

Test private text messaging with your existing Dot. External chat platforms require a separately configured adapter. Use a trusted personal PC and non-sensitive text only.

Extract the Windows ZIP and open 从这里开始.html for the Chinese guide. The demo needs no installation. Running the bridge requires Windows PowerShell and Node.js 24+. Initial setup needs local Codex assistance and account access to private Sites, plugins and events. Check current costs and shared quotas first. Stop if costs are unclear.

If the optional desktop shortcut fails, use 启动 Dot Bridge.cmd with its terminal open. Keep security settings intact. Exit via 退出面板 before closing the tab. A different or missing site address blocks re-pairing. Keep unresolved records and share only redacted diagnostics.

This beta was tested offline. Manual testing covered an isolated launcher prototype. The final shortcut, Windows consent dialog, credential storage and live end-to-end messaging still need verification in this build.

## MITNC-1.0 · 许可依据

Source available under MIT + NO CLAUDE (LicenseRef-MITNC-1.0). Restrictions apply to Anthropic and related parties. Read [LICENSE](LICENSE) before use or redistribution. This is a custom license.

依据[上游使用说明](https://github.com/the-shop/mitnc#how-to-apply-mitnc-10-to-your-repo)第一步，应用模板时将版权行替换为项目署名。相对[上游模板](https://github.com/the-shop/mitnc/blob/main/LICENSE)，仅将 The Shop 换为 Dot Bridge contributors。保留许可所要求的声明与限制。第三方材料的原许可不变。

Upstream template SHA-256 before substitution — 2090F6C6012B88DE074E5C60DE0A0FCD54BCCAE4B6250BE747EBE0E90C9DFB71
