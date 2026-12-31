# 会话分支维护说明

## 分叉与切换

`contract.ts` 声明会话进程接口。`worker.ts` 通过 `admitBySessionAccess` 检查会话权限，使用登录身份检查原作者。历史记录由当前对话的 `scanEntries` 按编号查找，不能从其他分支传入不可见的消息。

`prepare` 在一个 Durable 事务中核对当前主对话、运行状态和分叉位置。`forkConversation` 包含指定的记录。分支沿用锚点处的上下文，包括当时有效的摘要和工具结果，不复制运行中的任务或输入队列，也不绑定子代理任务。

- 编辑和撤回从目标消息之前的最后一条可见记录分叉。没有前一条记录时用 `createConversation` 建空对话。`pi.harness.input` 的正文用 `saidParts` 取出，按原文位置还原提及。聊天消息使用 `ChatEntry`。编辑重发沿用原收件人；如果提及当前会话的代理，Roam 会将消息转给它。排队中的消息使用 Roam 自带的操作。
- 重新生成从原问题本身分叉。`question` 从有正文、无工具调用且未失败或停止的回答向前查，遇到上一轮回答或重置就停。只接受当前用户直接发给 Pi 的输入，不跳过其他人的消息、插件输入或小组件。`targets` 分批检查已显示的回答，`prepare` 再次核对。问题与回答之间有工具调用、工具结果或会话仍在运行时，页面须先确认。

成员聊天只有随下一条用户输入发给模型时才进入上下文。Roam 的 `ChatDoc` 采用 `fork: "initial"`，不继承待转述的聊天。重新生成保留原输入及其中的聊天摘要和提及快照。编辑或撤回附有 `inputChat` 摘要的输入或聊天消息时，界面提示用户补充必要信息。

主对话的模型来自会话设置。切走后，Roam 可能移除原对话的设置行，但 Durable 仍保留原来的模型。新建和切回分支时都用 `configure` 同步选择。工作目录按会话设置解析，切换分支不会切换 Git 工作树。

## 存储与版本

`posvdm.branches.links` 是会话级 Durable 文档，版本 1，和分支在同一事务内创建。每条关系只保存 `base`（同组首个版本所在的对话）、`child`（新对话）、`anchor`（分叉锚点，0 表示开始处）和 `original`（同组首个版本的记录编号）。`original` 指向 `pi.assistant` 时是回答分支，其余为消息分支。记录编号在会话内唯一，两类版本独立分组。列表预览从记录读取，不另外保存正文。

`replacement` 查找锚点后的新版本。消息分支取第一条成员消息，跳过压缩标记、子代理回报和插件提醒。回答分支取首个完整回答；如果先出现另一条模型输入或重置，就不能把后来的回答算作重答。再次编辑或重答时，只有目标恰好是同类分支的这个版本，才沿用原分组。

`tree.ts` 按 `original` 汇总版本，用记录编号查找箭头，让后代分支继承祖先的切换按钮。撤回后尚未发言的分支也可以切换。未生成回答的分支只在列表中显示，不计入回答版本。版本箭头切换到该版本所在的分支，进一步分叉的对话从列表进入。

## 界面与发送

`web.tsx` 用 `composerPart` 在主对话输入框注册入口。`controls` 中的按钮通过 `Field.useActions()` 关联到 `below` 中的控制器。窄屏把按钮收入「更多」菜单时，控制器仍在原处，菜单关闭不会中断编辑或交接。

`rows.tsx` 通过 `data-main-foot` 找到同栏的 `data-transcript-scroller`。成员消息和完整回答都用行上的 `data-scroll-anchor="entry:编号"` 定位。回答的 `data-row-key` 可能只含时间戳，不用它判断身份。重答按钮挂在 `data-transcript-answer-foot` 的操作区，触屏上须避开原生按钮的 `::after` 热区。升级 Roam 时应核对这些标记、手机的按钮布局和键盘弹出时的页脚。

原地编辑使用独立的 `Composer`。附件功能就绪时会更换句柄，同一编辑器只填入一次原文。编辑行被历史分页卸载时，把同一个容器移到输入区，避免丢失编辑稿。快捷键只监听当前主输入框，排除输入法组合、建议弹层和非空草稿。取消不创建分支。

## 切换确认

分叉与 `setMain` 分属会话进程和服务器，不能作为一次事务提交。会话进程对同一来源的操作保留最多 30 秒的占位。切换失败时页面用本次票据解除占位，已建的分支仍可从列表打开。Roam 自带的发送和停止操作不受占位限制。需要停止时，页面调用原对话的 `abort`，让 Roam 处理排队消息，再核对分叉条件。

`setMain` 会重新挂载会话。发起操作的页面按宿主、用户、会话和目标对话暂存一次交接，新输入框取走后即删除。超过 15 秒不再自动发送，未被取走的交接 5 分钟后清理。刷新或关闭浏览器后不补发。

- 撤回只插入草稿。编辑重发等 `setMain` 确认，再用 `fresh` 检查新分支仍是主对话且锚点后没有消息，最后用 `AgentConversation.submit` 以用户身份发送。未收到确认时只恢复草稿。
- 重新生成等切换确认后，用 Send 权限调用 `start`。会话进程核对原作者、一次性票据、目标分支、最后一条记录、模型和运行状态，队列为空才在同一事务内提交 `continue`。不重复发送用户消息，也不把原问题放进草稿。

## 检查与测试

按 [README](../README.md#开发) 安装开发依赖。`npm run check` 执行 TypeScript、Biome 和 Pi Roam 的插件检查。Windows 的 `test/links.mjs` 只在检查与测试进程内用目录联接代替目录符号链接。

`npm test` 使用临时目录中的独立 Roam 服务和浏览器，不访问实际会话。`test/provider.ts` 用模拟模型回显请求里的用户消息和模型标识，并检查工具结果、聊天摘要和压缩摘要。切换响应丢失的测试只在临时插件副本里注入故障。找不到浏览器时设置 `CHROMIUM_BIN`。`BRANCH_SHOT` 可设为截图文件前缀。设置 `BRANCH_COMPANIONS` 为包含 `pi-roam-chat-width`、`pi-roam-continue` 和 `pi-roam-wakeup` 安装目录的路径，测试会加载这三个插件的副本并运行兼容性用例。只使用可信的插件目录。

## 发布

同步更新 `package.json`、`package-lock.json` 和 `plugin.json` 的版本号，在 `CHANGELOG.md` 记录变化。用 `npm pack --dry-run` 核对 `package.json` 的 `files`，确保包内没有测试供应商、截图、开发依赖或本机配置。README 中的截图使用 GitHub 上的原图。

`.github/workflows/check.yml` 在 Linux 和 Windows 上安装依赖、检查、测试并预览打包内容。两项检查都通过后，在同一提交上发布 GitHub Release。标签名为 `v` 加版本号，例如 `v0.1.0`。`.github/workflows/publish.yml` 核对标签与版本号，重新运行检查和测试，通过 npm Trusted Publishing 发布带来源证明的公开包。修改仓库名或发布工作流文件名时，核对 npm 上的绑定。

发布后运行 `npm view pi-roam-branches dist-tags`，确认 `latest` 指向目标版本。在空目录中运行 `npm pack pi-roam-branches`，核对包内清单和运行文件，并在独立的 Pi Roam 实例中验证安装。
