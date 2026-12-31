# 会话分支

在 [Pi Roam](https://www.npmjs.com/package/@earendil-works/pi-roam) 的主对话里，原地编辑或撤回自己的消息，也可以保留原问题，让 Pi 重新回答。每次都从所选位置新建分支，原对话和后续内容保留在原分支。

![第二版问题的第三份回答。问题和回答下方各有一组版本箭头](https://raw.githubusercontent.com/PosvdM/pi-roam-branches/main/docs/preview.png)

- **编辑**：点自己消息下方的铅笔，或在空输入框按 `↑` 修改最近一条。电脑默认按 `Enter` 重新发送，`Shift + Enter` 换行，`Esc` 取消。取消不创建分支，也不改底部的草稿。手机上还可以长按自己的消息选择编辑、撤回或删除。
- **撤回**：原文回到新分支的输入框，不会自动发送。
- **重新生成**：点回答下方的圆形箭头。想比较不同模型的回答，先切换模型，等选择生效再点。只支持 Pi 对本人直接提问的完整回答。重答会消耗额度，可能再次调用工具。原回答用过工具时，插件会先请你确认。

问题和回答分别编号。用各自下方的左右箭头切换版本，或从输入框旁的「会话分支」打开完整列表。尚未发言或未生成回答的分支也可以从列表打开。

<details>
<summary>查看分支列表示例</summary>

![列表保留原对话、修改后的问题和重新生成的回答，勾号标出当前分支](https://raw.githubusercontent.com/PosvdM/pi-roam-branches/main/docs/tree.png)

</details>

## 删除和恢复

- 点自己消息下方的垃圾桶，从这条消息开始删除当前分支的内容。点回答下方的垃圾桶则保留原问题，不会自动重答。如果该位置还有其他版本，会切到相邻版本。
- 在「会话分支」里可以删除整条分支，包括当前分支和原始对话。删除不影响其他分支或它们继承的内容。分支在运行或有消息排队时，请先停止或等它完成。
- 普通删除只会将分支移到「最近删除」，可以恢复。记录仍保存在会话里，不能用来清除敏感信息。
- **删除最后一个完整分支会永久删除整个会话**，包括「最近删除」中的分支和会话内的其他资源。插件会单独提示，只有选择「永久删除会话」才会执行。此操作需要上级工作区的移动权限，无法撤销。从中间删除且前面还有对话时，不会删除会话。

## 安装

适用于 Pi Roam 1.12.0。插件 ID 为 `posvdm.branches`，无需其他第三方插件或额外配置。

```sh
pi-roam plugin install npm:pi-roam-branches
```

如果提示 `npm isn't available to this Pi`，或 Windows 上解压、创建符号链接失败，可以手动安装：

1. 运行 `npm pack pi-roam-branches`，或从 [npm 软件包页面](https://www.npmjs.com/package/pi-roam-branches) 下载压缩包。
2. 将压缩包中 `package/` 下的内容解压到 `~/.config/pi/plugins/pi-roam-branches/`，确保 `plugin.json` 直接位于这个目录。无需运行 `npm install`。
3. 如果 Pi Roam 正在运行，执行 `pi-roam apply` 加载插件。

只用一种方式安装。手动更新前，先把旧目录移到插件目录之外。停用前先切到想保留在界面上的分支。停用不会删除分支数据，但 Pi Roam 1.12.0 没有内置的切换入口。

## 分支与历史记录

- **撤回不会删除记录。** 新分支不把原消息和后续内容作为对话历史发送给模型，也无法清除已经发送到模型服务的内容。
- **切换分支不会回滚文件或外部操作。** 各分支共用会话里的文件、子代理和其他资源。任务的后续通知仍可能送到当前主对话。编辑重发会重新读取提及的内容；重新生成沿用原问题附带的内容。
- 切换、删除和恢复对整个会话生效，包括其他设备和会话成员。操作需要会话的编辑、发送和停止权限。草稿按分支保存在当前浏览器。切换时请保持页面打开，连接中断时先核对分支和消息再重试。
- 在多人会话里，Roam 通常会把成员间的聊天摘要附在下一条发给 Pi 的消息里。重新生成保留原问题中的摘要。编辑或撤回后，之前的聊天仍然可见，但新消息不会重新附上原消息携带的摘要。必要时请在重发前补充相关信息。撤回后再次发送时，以当前设备的聊天模式为准。

## 开发

使用 Node.js 26.15.1 或更高版本，以及 Chrome 或 Chromium。

```sh
npm ci --ignore-scripts
npm run check
npm test
npm pack --dry-run
```

测试使用临时 Pi Roam 实例和模拟模型，不访问日常会话。实现、兼容性测试和发布流程见[维护说明](https://github.com/PosvdM/pi-roam-branches/blob/main/docs/maintenance.md)。

## 许可证

[AGPL-3.0-or-later](https://github.com/PosvdM/pi-roam-branches/blob/main/LICENSE)
