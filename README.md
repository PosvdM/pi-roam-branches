# 会话分支

在 [Pi Roam](https://www.npmjs.com/package/@earendil-works/pi-roam) 的主对话里，编辑或撤回自己发过的任意一条消息，从那里重新开始。原消息和后续回答保留在原分支，可以随时切回去。

![同一条消息有三个版本，当前显示第二个版本及其回答](https://raw.githubusercontent.com/PosvdM/pi-roam-branches/main/docs/preview.png)

编辑后选择「保存并发送」，新分支会重发修改后的消息。撤回只把原文放回新分支的输入框，不会自动发送。取消编辑不会创建分支。如果 Pi 正在回答，确认后会先停止当前回答。

用消息下方的左右箭头切换版本，或从输入框旁的「会话分支」打开完整列表。刚撤回、还没发新消息时，也能从列表切回原分支。

<details>
<summary>查看分支列表示例</summary>

![分支列表中保留原始对话和两次修改，勾号标出当前分支](https://raw.githubusercontent.com/PosvdM/pi-roam-branches/main/docs/tree.png)

</details>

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
- **切换分支不会回滚文件或外部操作。** 各分支共用会话里的文件、子代理和其他资源。任务的后续通知仍可能送到当前主对话。重发时会重新读取提及的内容。
- 切换对整个会话生效，包括其他设备和会话成员。操作需要会话的编辑、发送和停止权限。草稿按分支保存在当前浏览器。切换时请保持页面打开，连接中断时先核对分支和消息再重试。
- 在多人会话里，Roam 通常会把成员间的聊天摘要附在下一条发给 Pi 的消息里。分叉后，之前的聊天仍然可见，但新分支不会重新附上原消息携带的摘要。必要时请在重发前补充相关信息。撤回后再次发送时，以当前设备的聊天模式为准。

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
