# Security reports · 私下报告安全问题

For issues involving credentials, unauthorized access, unintended command execution or data sent to the wrong model, use [GitHub private vulnerability reporting](https://github.com/CaffreySun/trees-agent/security/advisories/new). If the form is unavailable, ask the maintainer to enable it without sharing details. Keep security reports out of public issues and pull requests.

Use a disposable project and synthetic data. Include the version, OS, Node.js version, workspace permissions, steps, expected behavior and impact. Never send keys, pairing links, cookies, browser storage, session databases or real project files. Revoke compromised credentials at their source. See [permissions and data](./docs/guide/en.md#permissions-and-data) for the local trust model.

## 中文

如果你发现配对凭据泄露、越权读取文件、向错误的模型发送材料，或其他可能影响用户数据的问题，请勿在公开 issue、讨论或合并请求中披露细节。

请在项目 GitHub 仓库的 **Security → Advisories** 中[私下报告](https://github.com/CaffreySun/trees-agent/security/advisories/new)。入口不可用时，请先通过已知的私密渠道联系维护者，也可以公开请求维护者开启该入口，暂不附上问题细节。

请用隔离项目和合成数据说明以下信息。

- `treesa --version`（旧版用 `trees-agent --version`）或源码提交、Node.js 版本、系统、前台或后台模式及涉事项目各自的权限选项。
- 最小复现步骤、预期结果、实际结果和可能影响的数据范围。
- 是否启用了系统命令，问题是否跨工作区、窗口或模型连接出现。

请勿附上密钥、启动链接、Cookie、浏览器存储、`run/browser.json`、窗口令牌、完整请求、真实项目文件或会话数据库。怀疑登录凭据泄露时可在设置中「退出此浏览器」。若要撤销全部浏览器的登录，先停止对应后台，再移走其数据目录下的 `run/browser.json`，重启后原登录失效。仅停机不会撤销浏览器登录。请妥善保护移出的文件和备份，勿恢复已泄露的登录记录。在相应服务商撤销受影响的密钥，并检查文件改动、后台进程和调用记录。

本版本用于个人在可信的本机环境中试用。只读模式仍可能把材料发给模型。所有配对窗口均可管理同一服务中的所有项目。网页信任项目后，Agent 可读写文件、直接执行本机命令。网页会记住最近 20 个项目中已确认的目录。关闭项目或停止后台保留信任。关闭命令、改为只读或移除最近记录可以撤销信任。更换目录内的代码不会触发重新确认。命令以当前系统用户权限运行，能访问其他项目、凭据和网络，没有系统沙箱。需要限制权限时可从终端用 `treesa . --read-only --single-workspace` 打开项目。运行边界、数据保存和现有检查见[本机安全评估](./docs/verification/本机安全评估.md)。
