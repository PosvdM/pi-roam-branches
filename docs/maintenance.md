# 会话分支维护说明

## 分叉与切换

`contract.ts` 声明会话进程接口。`worker.ts` 通过 `admitBySessionAccess` 沿用会话的配置权限，使用登录身份检查原作者。历史消息由当前对话的 `scanEntries` 按编号查找，不能从其他分支传入一条不可见的消息。`pi.harness.input` 的正文用 `saidParts` 取出，按原文位置还原提及。聊天消息使用 `ChatEntry`，编辑时沿用原收件人。如果在聊天中提及当前会话的代理，Roam 会将消息转给它。只有 Roam 的普通用户消息和聊天消息可编辑，排队中的消息使用 Roam 自带的操作。

`prepare` 在一个 Durable 事务中核对当前主对话、运行状态和分叉位置。`forkConversation` 包含指定的那条记录，因此锚点选目标消息之前的最后一条可见记录，不能只找上一条回答。没有前一条记录时用 `createConversation` 建空对话。两种对话都不绑定子代理任务。分支沿用 Durable 在锚点处的上下文，包含当时有效的摘要和工具结果，不复制运行中的任务或输入队列。

成员聊天只有随下一条用户输入发给模型时才进入上下文。Roam 的 `ChatDoc` 采用 `fork: "initial"`，不继承待转述的聊天。插件不写 Roam 的私有文档，也不把他人原话拼进用户的指令。编辑或撤回附有 `inputChat` 摘要的输入或聊天消息时，界面提示用户补充必要信息。

主对话的模型选择来自会话设置。切走后，Roam 可能移除原对话的设置行，但 Durable 仍保留原来的模型。新建和切回分支时都用 `configure` 同步选择，避免实际请求与输入框中的模型不同。工作目录按 Roam 的会话设置解析，切换分支不会切换 Git 工作树。

分叉与 `setMain` 分属会话进程和服务器，不能作为一次事务提交。会话进程对同一来源的操作保留最多 30 秒的占位。切换失败时页面用本次的票据解除占位，已建的分支仍可从列表打开。其他设备直接调用 Roam 自带的发送或停止操作不受这个占位限制。需要停止时，页面调用原对话的 `abort`，让 Roam 处理排队消息，再重新核对分叉条件。目标分支若在后台开始运行，仍可切回去查看或停止。

## 存储与版本

`posvdm.branches.links` 是会话级 Durable 文档，版本 1，和分支在同一事务内创建。每条关系只保存 `base`（同组首个版本所在的对话）、`child`（新对话）、`anchor`（分叉锚点，0 表示开始处）和 `original`（同组首个版本的消息编号）。列表预览和新版本的入口从记录读取，撤回后尚未发言的分支也能切换。修改持久字段时需要升级文档版本并测试旧数据迁移。

`tree.ts` 按 `original` 把同一位置的多次编辑归为一组，用消息编号找版本，让后代分支继承祖先的切换按钮。新版本取锚点后第一条成员消息，跳过压缩标记、子代理回报和插件提醒。再次编辑这一版时保留中间记录，不改变所属的版本组。列表按父子关系展开，缩进有上限。版本箭头切换到该版本所在的分支，进一步分叉的对话从列表进入。

## 界面与发送

`web.tsx` 用 `composerPart` 在主对话输入框注册入口。`controls` 中的按钮通过同一输入框的 `Field.useActions()` 关联到 `below` 中的控制器。窄屏把按钮收入「更多」菜单时，控制器仍在原处，菜单关闭不会中断编辑或交接。独立的 `Composer` 处理编辑，取消不创建分支。原生输入框在附件组件就绪时会更换句柄，同一编辑器只填入一次原文。`rows.tsx` 通过输入框的 `data-main-foot` 找到同一栏的 `data-transcript-scroller`，在 `data-row-key="e:编号"` 的成员消息下挂载版本箭头，仅在本人消息下提供编辑和撤回。升级 Roam 时，应核对这些 DOM 标记、手机输入框的按钮数量和键盘弹出时的页脚样式。

`setMain` 会重新挂载整个会话。原页面按页面宿主、用户、会话和目标对话暂存一次交接，新输入框取走后即删除。撤回只插入草稿。重发先等 `setMain` 确认，再用 `fresh` 检查新分支仍是主对话、且锚点后还没有消息，最后用 `AgentConversation.submit` 以用户身份发送。如果切换已经提交但页面没有收到确认，交接仍保留给新分支的输入框，只恢复草稿。重发不确定时将内容放回输入框。超过 15 秒不再自动发，未被取走的交接 5 分钟后清理。刷新或关闭浏览器会丢弃尚未完成的交接，不会在重新打开时自动发送。

## 检查与测试

按 [README](../README.md#开发) 安装开发依赖。`npm run check` 执行 TypeScript、Biome 和 Pi Roam 的插件检查。Windows 的 `test/links.mjs` 只在检查与测试进程内用目录联接代替目录符号链接。

`npm test` 使用临时目录中的独立 Roam 服务和浏览器，不访问实际会话。`test/provider.ts` 用模拟模型回显请求里的用户消息和模型标识，并检查工具结果、聊天摘要和压缩摘要。切换响应丢失的测试只在临时插件副本里注入故障。找不到浏览器时设置 `CHROMIUM_BIN`。`BRANCH_SHOT` 可设为截图文件前缀。设置 `BRANCH_COMPANIONS` 为包含 `pi-roam-chat-width`、`pi-roam-continue` 和 `pi-roam-wakeup` 安装目录的路径，测试会加载这三个插件的副本并运行兼容性用例。只使用可信的插件目录。

## 发布

同步更新 `package.json`、`package-lock.json` 和 `plugin.json` 的版本号，在 `CHANGELOG.md` 记录变化。用 `npm pack --dry-run` 核对 `package.json` 的 `files`，确保包内没有测试供应商、截图、开发依赖或本机配置。README 中的截图使用 GitHub 上的原图。

`.github/workflows/check.yml` 在 Linux 和 Windows 上安装依赖、检查、测试并预览打包内容。两项检查都通过后，在同一提交上发布 GitHub Release。标签名为 `v` 加版本号，例如 `v0.1.0`。`.github/workflows/publish.yml` 核对标签与版本号，重新运行检查和测试，通过 npm Trusted Publishing 发布带来源证明的公开包。修改仓库名或发布工作流文件名时，核对 npm 上的绑定。

发布后运行 `npm view pi-roam-branches dist-tags`，确认 `latest` 指向目标版本。在空目录中运行 `npm pack pi-roam-branches`，核对包内清单和运行文件，并在独立的 Pi Roam 实例中验证安装。
