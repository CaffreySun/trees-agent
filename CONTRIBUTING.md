# Contributing to Trees Agent · 参与 Trees Agent

[中文](#中文) · [Code of conduct](./CODE_OF_CONDUCT.md) · [Security](./SECURITY.md)

## What helps today

The maintainer develops Trees with feedback from users. We accept issues in English and Chinese. Only invited collaborators can open pull requests. Please discuss your use case before spending time on a patch.

[Open an issue](https://github.com/CaffreySun/trees-agent/issues/new/choose) with one topic.

- **Bug** · Give the version, platform, project permissions, minimal steps, expected result and actual result. For a conversation tree, say where you forked and what each branch should have seen.
- **Feature** · Describe the task, what stopped you and what you tried.
- **Feedback** · Tell us what you were trying to do and which step helped or got in the way.

Use made-up projects and conversations. Remove names, addresses, credentials and identifying paths. Send suspected security or privacy issues through [private reporting](./SECURITY.md).

## Maintainer workflow

Follow the [issue workflow](./docs/standards/Issue协作流程.md). Use separate worktrees for parallel changes. Show the same test failing before a fix and passing afterward. An independent reviewer verifies the combined commit. The project manager coordinates releases. A separate retrospective turns recurring failures into automated checks.

1. Create a short-lived branch from `main` for every change; do not commit directly to `main`. Merge it back once checks pass. Keep each commit focused on one independently verifiable change. Include a regression test for a fix when possible. Review generated changes as carefully as handwritten code.
2. Run `npm ci --ignore-scripts`, `npm run check` and `npm run test:design`. Run the [affected suites](./docs/guide/en.md#development), including service, browser or package tests when those boundaries change. Use disposable workspaces and controlled responses. Live models need separate authorization and may incur charges.
3. Review `git diff --cached` and `git diff --cached --check`. Check names, email addresses, file paths, fixtures and screenshots. Keep private projects, credentials, raw session logs and development archives out of Git. Use the [GitHub noreply address](https://github.com/settings/emails) for private commit email. Check both author and committer before pushing.
4. Write an English [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/) subject such as `fix(web): keep the draft when a branch reconnects`. Use `feat`, `fix`, `docs`, `test`, `refactor`, `ci` or `chore` as appropriate. Explain breaking changes and migration steps in the body. A collaborator PR should describe the behavior change, checks run and remaining gaps.
5. Update both guides when behavior changes. Add user-visible changes to the [changelog](./CHANGELOG.md). Check CI before releasing. Respect the [project license](./LICENSE) and preserve upstream notices.

## 中文

维护者按 [Issue 协作流程](./docs/standards/Issue协作流程.md)分派任务、对照修复前后结果、独立验收和复盘，由项目经理统一交付。

Trees 目前由维护者主导开发，欢迎用中文或英文[提交 Issue](https://github.com/CaffreySun/trees-agent/issues/new/choose)。暂时只接受受邀协作者的 PR。动手改代码之前，建议先说说你遇到的问题。

- **报告问题**　每个 Issue 描述一个问题。写明版本、运行环境、项目权限、复现步骤、预期和实际结果。涉及分叉时，请指出从哪里分叉、各分支应看到什么。
- **功能建议**　说明要完成的任务、卡在哪里、试过哪些办法。
- **使用反馈**　告诉我们哪一步帮到了你，哪一步容易误解。

请用虚构项目和对话举例，删去真实姓名、单位、路径、服务地址和凭据。安全或隐私问题请[私下报告](./SECURITY.md)，并遵守[行为准则](./CODE_OF_CONDUCT.md)。

每次改动都从 `main` 新建短期分支，不在 `main` 上直接提交；检查通过后再合入。每个提交完成一项可独立验证的改动。用英文写提交标题，例如 `fix(web): keep the draft when a branch reconnects`。提交前检查暂存差异、作者与提交者邮箱，按[开发与验证规范](./docs/standards/开发与验证规范.md)运行[相关检查](./docs/guide/zh-CN.md#开发与验证)。工具生成的内容也需逐项复核。同步更新中英文指南和[版本记录](./CHANGELOG.md)，说明验证方法、结果和未覆盖的情况。真实模型测试需另行授权。
